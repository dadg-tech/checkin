package httpapi

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

func (a *garageAPI) symptomFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	entry, err := carRequest(r).garage.Symptom(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if entry.FilePath == "" {
		handleError(w, r, store.ErrNotFound)
		return
	}
	file, err := a.media.Open(entry.FilePath)
	if err != nil {
		handleError(w, r, store.ErrNotFound)
		return
	}
	defer file.Close()
	download := r.URL.Query().Get("download") == "1"
	if isPreviewImage(entry.ContentType) && !download {
		preview, err := photopreview.Make(r.Context(), file, domain.MaxAttachmentBytes)
		serveImagePreview(w, r, entry.FilePath, imagePreview{data: preview.Data, contentType: preview.ContentType}, err)
		return
	}
	if download {
		name := uploads.DisplayName("recording"+symptomExtForContentType(entry.ContentType), entry.ContentType)
		w.Header().Set("Content-Type", entry.ContentType)
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
		http.ServeContent(w, r, name, time.Time{}, file)
		return
	}
	w.Header().Set("Content-Type", entry.ContentType)
	w.Header().Set("Content-Disposition", "inline")
	http.ServeContent(w, r, "recording", time.Time{}, file)
}

func symptomExtForContentType(contentType string) string {
	if ext := uploads.ExtensionForContentType(contentType); ext != "" {
		return ext
	}
	switch contentType {
	case "audio/ogg":
		return ".ogg"
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav":
		return ".wav"
	case "audio/mp4":
		return ".m4a"
	case "video/mp4":
		return ".mp4"
	default:
		return ""
	}
}

func attachmentID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("attachmentId"), 10, 64)
	if err != nil || id <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID вложения.", "attachmentId")
		return 0, false
	}
	return id, true
}

func (a *garageAPI) symptomAttachments(w http.ResponseWriter, r *http.Request) {
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	repo := a.forSymptomMedia(carRequest(r).CarScope)
	items, err := repo.SymptomAttachments(r.Context(), symptomID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	carID := carRequest(r).CarID
	resp := make([]symptomAttachmentResponse, 0, len(items))
	for _, item := range items {
		resp = append(resp, symptomAttachmentJSON(carID, item))
	}
	sendJSON(w, http.StatusOK, itemList[symptomAttachmentResponse]{resp})
}

func (a *garageAPI) uploadSymptomAttachment(w http.ResponseWriter, r *http.Request) {
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте фото, аудио или видео в поле file.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	files := r.MultipartForm.File["file"]
	if len(r.MultipartForm.File) != 1 || len(files) != 1 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Приложите один файл в поле file.", "file")
		return
	}
	var durationSec *float64
	if raw := strings.TrimSpace(r.PostForm.Get("durationSec")); raw != "" {
		value, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			handleError(w, r, &domain.ValidationError{Field: "durationSec", Message: "Укажите положительную длительность."})
			return
		}
		durationSec = &value
	}
	header := files[0]
	if header.Size > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return
	}
	file, err := header.Open()
	if err != nil {
		internalError(w, r, err)
		return
	}
	defer file.Close()
	reader := bufio.NewReader(file)
	sample, err := reader.Peek(512)
	if err != nil && !errors.Is(err, io.EOF) {
		internalError(w, r, err)
		return
	}
	hint := header.Header.Get("Content-Type") + " " + strings.ToLower(header.Filename)
	mediaKind, contentType, ext := domain.SymptomAttachmentMediaType(sample, hint)
	if contentType == "" {
		sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment",
			"Поддерживаются фото JPEG, PNG, WebP, аудио MP3, M4A, OGG, WebM, WAV и видео MP4, WebM, MOV.", "file")
		return
	}
	scope := carRequest(r)
	att := domain.SymptomAttachment{
		SymptomID:   symptomID,
		MediaKind:   mediaKind,
		ContentType: contentType,
		DurationSec: durationSec,
		FilePath:    carUploadPath(scope.CarScope, "symptoms/"+rand.Text()+ext),
	}
	hash := sha256.New()
	size, err := a.media.put(att.FilePath, io.TeeReader(reader, hash), domain.MaxAttachmentBytes)
	if err != nil {
		if errors.Is(err, uploads.ErrTooLarge) {
			attachmentTooLarge(w)
		} else {
			internalError(w, r, err)
		}
		return
	}
	att.SizeBytes = size
	att.FileDigest = hash.Sum(nil)
	repo := a.forSymptomMedia(scope.CarScope)
	saved, err := repo.CreateSymptomAttachment(r.Context(), att)
	if err != nil {
		a.media.removeFiles(scope.CarScope, []string{att.FilePath})
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, symptomAttachmentJSON(scope.CarID, saved))
}

func (a *garageAPI) deleteSymptomAttachment(w http.ResponseWriter, r *http.Request) {
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	attID, ok := attachmentID(w, r)
	if !ok {
		return
	}
	repo := a.forSymptomMedia(carRequest(r).CarScope)
	filePath, err := repo.DeleteSymptomAttachment(r.Context(), symptomID, attID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, []string{filePath})
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) symptomAttachmentFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	attID, ok := attachmentID(w, r)
	if !ok {
		return
	}
	repo := a.forSymptomMedia(carRequest(r).CarScope)
	item, err := repo.SymptomAttachment(r.Context(), symptomID, attID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	scope := carRequest(r)
	if !strings.HasPrefix(item.FilePath, carUploadPath(scope.CarScope, "symptoms")+"/") {
		handleError(w, r, store.ErrNotFound)
		return
	}
	file, err := a.media.Open(item.FilePath)
	if err != nil {
		handleError(w, r, store.ErrNotFound)
		return
	}
	defer file.Close()
	download := r.URL.Query().Get("download") == "1"
	if isPreviewImage(item.ContentType) && !download {
		preview, err := photopreview.Make(r.Context(), file, domain.MaxAttachmentBytes)
		serveImagePreview(w, r, item.FilePath, imagePreview{data: preview.Data, contentType: preview.ContentType}, err)
		return
	}
	if download {
		name := uploads.DisplayName("attachment"+symptomExtForContentType(item.ContentType), item.ContentType)
		w.Header().Set("Content-Type", item.ContentType)
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
		http.ServeContent(w, r, name, time.Time{}, file)
		return
	}
	w.Header().Set("Content-Type", item.ContentType)
	w.Header().Set("Content-Disposition", "inline")
	http.ServeContent(w, r, "attachment", time.Time{}, file)
}
