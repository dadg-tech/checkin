package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/uploads"
)

type attachmentResponse struct {
	domain.Attachment
	FileURL string `json:"fileUrl"`
}

func attachmentJSON(carID domain.CarID, a domain.Attachment) attachmentResponse {
	return attachmentResponse{
		Attachment: a,
		FileURL:    fmt.Sprintf("%s/attachments/%d/file", carURL(carID), a.ID),
	}
}

func (a *API) listAttachments(w http.ResponseWriter, r *http.Request) {
	expenseStr := strings.TrimSpace(r.URL.Query().Get("expenseId"))
	serviceLogStr := strings.TrimSpace(r.URL.Query().Get("serviceLogId"))
	if (expenseStr == "" && serviceLogStr == "") || (expenseStr != "" && serviceLogStr != "") {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите expenseId или serviceLogId.", "target")
		return
	}

	var items []domain.Attachment
	var err error
	if expenseStr != "" {
		id, parseErr := strconv.ParseInt(expenseStr, 10, 64)
		if parseErr != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID расхода.", "expenseId")
			return
		}
		items, err = carRequest(r).repo.AttachmentsForExpense(r.Context(), id)
	} else {
		id, parseErr := strconv.ParseInt(serviceLogStr, 10, 64)
		if parseErr != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID работы.", "serviceLogId")
			return
		}
		items, err = carRequest(r).repo.AttachmentsForServiceLog(r.Context(), id)
	}
	if err != nil {
		handleError(w, r, err)
		return
	}

	resp := make([]attachmentResponse, 0, len(items))
	carID := carRequest(r).CarID
	for _, item := range items {
		resp = append(resp, attachmentJSON(carID, item))
	}
	sendJSON(w, http.StatusOK, itemList[attachmentResponse]{resp})
}

func (a *API) uploadAttachment(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте файл в поле file.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()

	expenseStr := strings.TrimSpace(r.FormValue("expenseId"))
	serviceLogStr := strings.TrimSpace(r.FormValue("serviceLogId"))
	if (expenseStr == "" && serviceLogStr == "") || (expenseStr != "" && serviceLogStr != "") {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите expenseId или serviceLogId.", "target")
		return
	}

	var expenseID, serviceLogID *int64
	if expenseStr != "" {
		id, err := strconv.ParseInt(expenseStr, 10, 64)
		if err != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID расхода.", "expenseId")
			return
		}
		expenseID = &id
	} else {
		id, err := strconv.ParseInt(serviceLogStr, 10, 64)
		if err != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID работы.", "serviceLogId")
			return
		}
		serviceLogID = &id
	}
	files := r.MultipartForm.File["file"]
	if len(files) == 0 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Добавьте файл чека или заказ-наряда.", "file")
		return
	}
	hash := sha256.New()
	staged, ok := a.stageAttachmentHeader(w, r, files[0], hash)
	if !ok {
		return
	}
	staged.ExpenseID = expenseID
	staged.ServiceLogID = serviceLogID

	att, created, err := carRequest(r).repo.SaveAttachment(r.Context(), staged, key, hash.Sum(nil))
	if !created {
		a.removeUploadFiles(carRequest(r).CarScope, []string{staged.FilePath})
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), attachmentJSON(carRequest(r).CarID, att))
}

// Decode the ordinary JSON body or a multipart envelope with the same payload.
// The caller owns the staged file until the transaction commits.
func (a *API) decodeWithAttachment(w http.ResponseWriter, r *http.Request, input any, nullable ...string) (*domain.Attachment, bool) {
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mediaType != "multipart/form-data" {
		return nil, decodeJSON(w, r, input, nullable...)
	}

	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(128<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Не удалось разобрать multipart-запрос.", "")
		}
		return nil, false
	}
	defer r.MultipartForm.RemoveAll()

	payloads := r.MultipartForm.Value["payload"]
	if len(payloads) != 1 {
		sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать данные формы вместе с файлом. Попробуйте отправить снова.", "payload")
		return nil, false
	}
	if len(payloads[0]) > maxJSONBodyBytes {
		sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст и попробуйте снова.", "")
		return nil, false
	}
	if !decodeJSONReader(w, strings.NewReader(payloads[0]), input, nullable...) {
		return nil, false
	}
	files := r.MultipartForm.File["file"]
	switch len(files) {
	case 0:
		return nil, true
	case 1:
		hash := sha256.New()
		staged, ok := a.stageAttachmentHeader(w, r, files[0], hash)
		if !ok {
			return nil, false
		}
		staged.FileDigest = hash.Sum(nil)
		return &staged, true
	default:
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Можно прикрепить только один файл.", "file")
		return nil, false
	}
}

func (a *API) stageAttachmentHeader(w http.ResponseWriter, r *http.Request, header *multipart.FileHeader, digest io.Writer) (domain.Attachment, bool) {
	if header.Size > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return domain.Attachment{}, false
	}
	file, err := header.Open()
	if err != nil {
		internalError(w, r, err)
		return domain.Attachment{}, false
	}
	defer file.Close()

	reader := bufio.NewReader(io.LimitReader(file, domain.MaxAttachmentBytes+1))
	sample, err := reader.Peek(512)
	if err != nil && !errors.Is(err, io.EOF) {
		internalError(w, r, err)
		return domain.Attachment{}, false
	}
	if len(sample) == 0 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Файл пустой.", "file")
		return domain.Attachment{}, false
	}
	contentType := http.DetectContentType(sample)
	if !domain.ValidAttachmentContentType(contentType) {
		sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment", "Поддерживаются JPEG, PNG, WebP и PDF.", "file")
		return domain.Attachment{}, false
	}

	originalName := uploads.DisplayName(header.Filename, contentType)
	var src io.Reader = reader
	if digest != nil {
		// Preserve the request fingerprint across retries of uploads made by older servers.
		src = io.TeeReader(src, digest)
	}
	if isPreviewImage(contentType) {
		data, err := io.ReadAll(src)
		if err != nil {
			internalError(w, r, err)
			return domain.Attachment{}, false
		}
		if len(data) > domain.MaxAttachmentBytes {
			attachmentTooLarge(w)
			return domain.Attachment{}, false
		}
		data, contentType, err = photopreview.StripMetadata(r.Context(), data, contentType)
		if err != nil {
			sendError(w, http.StatusUnprocessableEntity, "invalid_attachment", "Не удалось обработать изображение.", "file")
			return domain.Attachment{}, false
		}
		src = bytes.NewReader(data)
	}
	relPath := carUploadPath(carRequest(r).CarScope, "attachments/att-"+rand.Text()+uploads.ExtensionForContentType(contentType))
	sizeBytes, err := a.files.Put(relPath, src, domain.MaxAttachmentBytes)
	if errors.Is(err, uploads.ErrTooLarge) {
		attachmentTooLarge(w)
		return domain.Attachment{}, false
	}
	if err != nil {
		internalError(w, r, err)
		return domain.Attachment{}, false
	}

	return domain.Attachment{
		FilePath:     relPath,
		OriginalName: originalName,
		ContentType:  contentType,
		SizeBytes:    sizeBytes,
	}, true
}

func (a *API) attachmentFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	scope := carRequest(r)
	att, err := scope.repo.Attachment(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	file, err := a.openAttachment(scope.CarScope, att.FilePath)
	if err != nil {
		sendError(w, http.StatusNotFound, "not_found", "Файл вложения не найден.", "")
		return
	}
	defer file.Close()

	if r.URL.Query().Get("download") == "1" || !isPreviewImage(att.ContentType) {
		serveOriginal(w, r, file, att.FilePath, att.OriginalName, att.ContentType)
		return
	}
	preview, err := makeImagePreview(r.Context(), file, domain.MaxAttachmentBytes)
	serveImagePreview(w, r, att.FilePath, preview, err)
}

func isPreviewImage(contentType string) bool {
	return contentType == "image/jpeg" || contentType == "image/png" || contentType == "image/webp"
}

func (a *API) openAttachment(scope domain.CarScope, storedPath string) (uploads.File, error) {
	dir, _ := path.Split(storedPath)
	// Single-garage uploads predate the per-car directories.
	if dir != carUploadPath(scope, "attachments")+"/" && dir != "attachments/" {
		return nil, os.ErrNotExist
	}
	return a.files.Open(storedPath)
}

func serveOriginal(w http.ResponseWriter, r *http.Request, file io.ReadSeeker, storedPath, name, contentType string) {
	if !domain.ValidAttachmentContentType(contentType) {
		contentType = "application/octet-stream"
	}
	name = uploads.DisplayName(name, contentType)
	ext := path.Ext(name)
	want := uploads.ExtensionForContentType(contentType)
	if want != "" && !strings.EqualFold(ext, want) && !(want == ".jpg" && strings.EqualFold(ext, ".jpeg")) {
		name = strings.TrimSuffix(name, ext)
		if name == "" {
			name = "receipt"
		}
		name += want
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256([]byte(storedPath))))
	http.ServeContent(w, r, name, time.Time{}, file)
}

func serveImagePreview(w http.ResponseWriter, r *http.Request, storedPath string, preview imagePreview, err error) {
	switch {
	case r.Context().Err() != nil:
		return
	case errors.Is(err, context.DeadlineExceeded):
		sendError(w, http.StatusServiceUnavailable, "preview_busy", "Не удалось подготовить просмотр вовремя. Попробуйте снова или скачайте оригинал.", "")
	case err != nil:
		sendError(w, http.StatusUnprocessableEntity, "preview_unavailable", "Предпросмотр недоступен. Скачайте оригинал.", "")
	default:
		w.Header().Set("Content-Type", preview.contentType)
		w.Header().Set("Content-Disposition", "inline")
		w.Header().Set("Content-Security-Policy", "default-src 'none'")
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256([]byte(storedPath+"-preview-4"))))
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(preview.data))
	}
}

func (a *API) deleteAttachment(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	filePath, err := carRequest(r).repo.DeleteAttachment(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.removeUploadFiles(carRequest(r).CarScope, []string{filePath})
	w.WriteHeader(http.StatusNoContent)
}

func attachmentTooLarge(w http.ResponseWriter) {
	sendError(w, http.StatusRequestEntityTooLarge, "attachment_too_large", "Максимальный размер файла — 10 МБ.", "file")
}

func (a *API) removeUploadFiles(scope domain.CarScope, paths []string) {
	for _, p := range paths {
		// Older uploads have no per-car prefix.
		if p == "" || (strings.HasPrefix(p, "users/") && !strings.HasPrefix(p, carUploadPath(scope, "")+"/")) {
			continue
		}
		if err := a.files.Delete(p); err != nil {
			slog.Error("remove upload file", "error", err)
		}
	}
}
