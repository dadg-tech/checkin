package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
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

func (a *garageAPI) listAttachments(w http.ResponseWriter, r *http.Request) {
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
		items, err = carRequest(r).garage.AttachmentsForExpense(r.Context(), id)
	} else {
		id, parseErr := strconv.ParseInt(serviceLogStr, 10, 64)
		if parseErr != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID работы.", "serviceLogId")
			return
		}
		items, err = carRequest(r).garage.AttachmentsForServiceLog(r.Context(), id)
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

func (a *garageAPI) uploadAttachment(w http.ResponseWriter, r *http.Request) {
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

	att, created, err := carRequest(r).garage.SaveAttachment(r.Context(), staged, key, hash.Sum(nil))
	if !created {
		a.media.removeFiles(carRequest(r).CarScope, []string{staged.FilePath})
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), attachmentJSON(carRequest(r).CarID, att))
}

func (a *garageAPI) attachmentFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	scope := carRequest(r)
	att, err := scope.garage.Attachment(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	file, err := a.media.openAttachment(scope.CarScope, att.FilePath)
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

func (a *garageAPI) deleteAttachment(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	filePath, err := carRequest(r).garage.DeleteAttachment(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, []string{filePath})
	w.WriteHeader(http.StatusNoContent)
}

func attachmentTooLarge(w http.ResponseWriter) {
	sendError(w, http.StatusRequestEntityTooLarge, "attachment_too_large", "Максимальный размер файла — 10 МБ.", "file")
}
