package httpapi

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/symptomreport"
	"checkin/server/internal/uploads"
)

type symptomResponse struct {
	domain.Symptom
	FileURL string `json:"fileUrl,omitempty"`
}

func symptomJSON(carID domain.CarID, entry domain.Symptom) symptomResponse {
	result := symptomResponse{Symptom: entry}
	if entry.FilePath != "" {
		result.FileURL = fmt.Sprintf("%s/symptoms/%d/file", carURL(carID), entry.ID)
	}
	return result
}

func (a *garageAPI) symptoms(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	entries, err := scope.garage.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	items := make([]symptomResponse, 0, len(entries))
	for _, entry := range entries {
		items = append(items, symptomJSON(scope.CarID, entry))
	}
	sendJSON(w, http.StatusOK, itemList[symptomResponse]{items})
}

func (a *garageAPI) createSymptom(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте заметку и, если есть, запись.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	entry := domain.Symptom{Note: r.PostForm.Get("note"), Date: domain.Today()}
	var providedDate *string
	if rawDate := r.PostForm.Get("date"); strings.TrimSpace(rawDate) != "" {
		value := rawDate
		providedDate = &value
		entry.Date = rawDate
	}
	var providedOdometer *int64
	if rawOdometer := strings.TrimSpace(r.PostForm.Get("odometerKm")); rawOdometer != "" {
		km, err := strconv.ParseInt(rawOdometer, 10, 64)
		if err != nil {
			handleError(w, r, &domain.ValidationError{Field: "odometerKm", Message: "Укажите целый пробег."})
			return
		}
		providedOdometer = &km
		entry.OdometerKm = &km
	}
	if err := domain.ValidateSymptom(entry); err != nil {
		handleError(w, r, err)
		return
	}
	files := r.MultipartForm.File["file"]
	if len(r.MultipartForm.File) > 0 && (len(r.MultipartForm.File) != 1 || len(files) != 1) {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Приложите одну запись в поле file.", "file")
		return
	}
	scope := carRequest(r)
	if len(files) == 1 {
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
		video := strings.HasPrefix(header.Header.Get("Content-Type"), "video/") || strings.HasSuffix(strings.ToLower(header.Filename), ".mp4")
		contentType, ext := domain.SymptomMediaType(sample, video)
		if contentType == "" {
			sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment", "Поддерживаются фото JPEG, PNG, WebP, а также OGG, MP3, WAV, M4A и MP4.", "file")
			return
		}
		entry.ContentType = contentType
		entry.FilePath = carUploadPath(scope.CarScope, "symptoms/"+rand.Text()+ext)
		hash := sha256.New()
		if _, err := a.media.put(entry.FilePath, io.TeeReader(reader, hash), domain.MaxAttachmentBytes); err != nil {
			internalError(w, r, err)
			return
		}
		entry.FileDigest = hash.Sum(nil)
	}
	zones := make([]domain.ServiceZone, 0, len(r.PostForm["zone"]))
	for _, zone := range r.PostForm["zone"] {
		zones = append(zones, domain.ServiceZone(zone))
	}
	digest := symptomRequestDigest(entry, providedDate, providedOdometer, zones)
	saved, created, err := scope.garage.CreateSymptomWithReceipt(r.Context(), entry, key, digest, zones...)
	if !created {
		a.media.removeFiles(carRequest(r).CarScope, []string{entry.FilePath})
	}
	if errors.Is(err, store.ErrIdempotencyConflict) {
		sendError(w, http.StatusConflict, "symptom_already_saved", "Предыдущая запись уже сохранена. Вернитесь в дневник и проверьте её.", "Idempotency-Key")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), symptomJSON(scope.CarID, saved))
}

type symptomRequestFingerprint struct {
	Note       string   `json:"note"`
	Date       *string  `json:"date"`
	OdometerKm *int64   `json:"odometerKm"`
	Zones      []string `json:"zones"`
	FileDigest []byte   `json:"fileDigest"`
}

func symptomRequestDigest(entry domain.Symptom, providedDate *string, providedOdometer *int64, zones []domain.ServiceZone) [32]byte {
	sortedZones := make([]string, len(zones))
	for i, zone := range zones {
		sortedZones[i] = string(zone)
	}
	sort.Strings(sortedZones)
	return requestDigest(symptomRequestFingerprint{
		Note:       strings.TrimSpace(entry.Note),
		Date:       providedDate,
		OdometerKm: providedOdometer,
		Zones:      sortedZones,
		FileDigest: entry.FileDigest,
	})
}

func (a *garageAPI) deleteSymptom(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	file, err := carRequest(r).garage.DeleteSymptom(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, []string{file})
	w.WriteHeader(http.StatusNoContent)
}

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

func (a *garageAPI) symptomReport(w http.ResponseWriter, r *http.Request) {
	repo := carRequest(r).garage
	car, err := repo.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	entries, err := repo.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+symptomreport.Filename+`"`)
	if r.Method == http.MethodHead {
		return
	}
	if err := symptomreport.Write(r.Context(), w, a.media, car.Name, entries); err != nil {
		// The response may already contain media. Never finish a partial download.
		panic(http.ErrAbortHandler)
	}
}
