package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

func (a *integrationsAPI) uploadMCPAttachment(w http.ResponseWriter, r *http.Request) {
	ticket, ok := mcpUploadTicket(w, r, 5)
	if !ok {
		return
	}
	ctx := r.Context()
	grant, err := a.store.MCPAttachmentUploadGrant(ctx, ticket[:], time.Now())
	if !checkMCPUploadGrant(w, r, err) {
		return
	}
	if grant.Uploaded {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	data, err := readMCPAttachmentBody(w, r)
	if err != nil {
		return
	}
	if len(data) == 0 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Файл пустой.", "file")
		return
	}
	hash := sha256.Sum256(data)
	if !bytes.Equal(hash[:], grant.FileHash) || int64(len(data)) != grant.SizeBytes {
		sendError(w, http.StatusBadRequest, "file_mismatch", "Загрузите подтверждённый файл.", "file")
		return
	}
	sample := data
	if len(sample) > 512 {
		sample = sample[:512]
	}
	contentType := http.DetectContentType(sample)
	if !domain.ValidAttachmentContentType(contentType) || contentType != grant.ContentType {
		sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment", "Поддерживаются JPEG, PNG, WebP и PDF.", "file")
		return
	}
	scope, ok := a.authorizeMCPUpload(w, r, grant.UserID, grant.CarID, store.PermRecord)
	if !ok {
		return
	}
	data, contentType, err = photopreview.StripMetadata(ctx, data, contentType)
	if err != nil {
		sendError(w, http.StatusUnprocessableEntity, "invalid_attachment", "Не удалось обработать изображение.", "file")
		return
	}
	if err := checkCarMediaQuota(ctx, scope, a.forCar(scope), a.media, int64(len(data)), 1, false); err != nil {
		writeMediaQuotaError(w, r, err)
		return
	}
	name := carUploadPath(scope, "attachments/att-"+rand.Text()+uploads.ExtensionForContentType(contentType))
	if _, err := a.media.put(name, bytes.NewReader(data), domain.MaxAttachmentBytes); err != nil {
		if errors.Is(err, uploads.ErrTooLarge) {
			attachmentTooLarge(w)
		} else {
			internalError(w, r, err)
		}
		return
	}
	stored, err := a.forCar(scope).FinishMCPAttachmentUpload(ctx, ticket[:], hash[:], name, contentType, int64(len(data)), time.Now())
	if err != nil || !stored {
		a.media.removeFiles(scope, []string{name})
	}
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "Upload expired or invalid", http.StatusUnauthorized)
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func readMCPAttachmentBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes)
	var buf bytes.Buffer
	_, err := buf.ReadFrom(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
			return nil, err
		}
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Не удалось прочитать файл.", "file")
		return nil, err
	}
	return buf.Bytes(), nil
}

func (a *integrationsAPI) previewMCPAttachment(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !garagemcp.SecureTransport(r) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	token := r.PathValue("token")
	if !strings.HasPrefix(token, "cap_") || len(token) < 5 || len(token) > 200 {
		http.NotFound(w, r)
		return
	}
	digest := sha256.Sum256([]byte(token))
	file, err := a.store.MCPAttachmentPreview(r.Context(), digest[:], time.Now())
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		internalError(w, r, err)
		return
	}
	if !isPreviewImage(file.ContentType) {
		http.NotFound(w, r)
		return
	}
	scope := domain.CarScope{UserID: file.OwnerID, CarID: file.CarID}
	stored, err := a.media.openAttachment(scope, file.FilePath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer stored.Close()
	preview, err := makeImagePreview(r.Context(), stored, domain.MaxAttachmentBytes)
	if errors.Is(err, context.DeadlineExceeded) {
		sendError(w, http.StatusServiceUnavailable, "preview_busy", "Не удалось подготовить просмотр вовремя. Попробуйте снова.", "")
		return
	}
	if err != nil {
		sendError(w, http.StatusUnprocessableEntity, "preview_unavailable", "Предпросмотр недоступен.", "")
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'")
	w.Header().Set("Content-Type", preview.contentType)
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(preview.data)))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(preview.data))
}
