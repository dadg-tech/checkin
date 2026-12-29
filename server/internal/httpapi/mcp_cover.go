package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"image"
	"io"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
)

// Upload binary output directly, without exposing a garage token to the
// image generator or putting megabytes of base64 in the MCP conversation.
func (a *integrationsAPI) uploadMCPCover(w http.ResponseWriter, r *http.Request) {
	ticket, ok := mcpUploadTicket(w, r, 4)
	if !ok {
		return
	}
	ctx := r.Context()
	grant, err := a.store.MCPCoverUpload(ctx, ticket[:], time.Now())
	if !checkMCPUploadGrant(w, r, err) {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPhotoSize))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			photoTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_photo", "Не удалось прочитать файл.", "file")
		}
		return
	}
	hash := sha256.Sum256(data)
	if !bytes.Equal(hash[:], grant.FileHash) {
		sendError(w, 400, "file_mismatch", "Загрузите подтверждённый файл.", "file")
		return
	}
	scope, ok := a.authorizeMCPUpload(w, r, grant.UserID, grant.CarID, store.PermManage)
	if !ok {
		return
	}
	mime, err := studioImageType(ctx, data)
	if err != nil {
		sendError(w, http.StatusServiceUnavailable, "preview_busy", "Не удалось проверить обложку вовремя. Попробуйте ещё раз.", "file")
		return
	}
	if mime == "" {
		sendError(w, 415, "invalid_photo", "Нужна горизонтальная обложка PNG или WebP с прозрачным фоном до 16 Мп.", "file")
		return
	}
	data, mime, err = photopreview.StripMetadata(ctx, data, mime)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			sendError(w, http.StatusServiceUnavailable, "preview_busy", "Не удалось подготовить обложку вовремя. Попробуйте ещё раз.", "file")
		} else {
			sendError(w, http.StatusUnprocessableEntity, "invalid_photo", "Не удалось обработать обложку.", "file")
		}
		return
	}
	if err := checkCarMediaQuota(ctx, scope, a.forCar(scope), a.media, int64(len(data)), 1, true); err != nil {
		writeMediaQuotaError(w, r, err)
		return
	}
	name := carUploadPath(scope, studioPhotoPrefix+rand.Text())
	if _, err := a.media.put(name, bytes.NewReader(data), maxPhotoSize); err != nil {
		internalError(w, r, err)
		return
	}
	err = a.media.applyPhoto(scope, &name, nil, func() (*string, bool, error) {
		return a.forCar(scope).ApplyMCPCover(ctx, ticket[:], hash[:], name, mime, time.Now())
	})
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func mcpUploadTicket(w http.ResponseWriter, r *http.Request, minLength int) ([32]byte, bool) {
	if !garagemcp.SecureTransport(r) || len(r.Header.Values("Origin")) != 0 {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return [32]byte{}, false
	}
	secret := bearerCredential(r.Header.Values("Authorization"))
	if !strings.HasPrefix(secret, "cku_") || len(secret) < minLength {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return [32]byte{}, false
	}
	return sha256.Sum256([]byte(secret)), true
}

func checkMCPUploadGrant(w http.ResponseWriter, r *http.Request, err error) bool {
	if err == nil {
		return true
	}
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "Upload expired or invalid", http.StatusUnauthorized)
	} else {
		internalError(w, r, err)
	}
	return false
}

func (a *integrationsAPI) authorizeMCPUpload(w http.ResponseWriter, r *http.Request, userID domain.UserID, carID domain.CarID, permission store.CarPerm) (domain.CarScope, bool) {
	ctx := r.Context()
	var scope domain.CarScope
	err := a.ensureWritable(ctx, userID)
	if err == nil {
		scope, err = a.store.AuthorizeCar(ctx, userID, carID, permission)
	}
	if err != nil {
		handleError(w, r, err)
	}
	return scope, err == nil
}

func studioImageType(ctx context.Context, data []byte) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, previewTimeout)
	defer cancel()
	config, format, err := image.DecodeConfig(previewReader{ctx, bytes.NewReader(data)})
	if err != nil || (format != "png" && format != "webp") || config.Width <= config.Height || config.Height <= 0 || config.Width > 10000 || config.Width*config.Height > 16_000_000 {
		return "", ctx.Err()
	}
	select {
	case imageDecodeSlot <- struct{}{}:
		defer func() { <-imageDecodeSlot }()
	case <-ctx.Done():
		return "", ctx.Err()
	}
	img, _, err := image.Decode(previewReader{ctx, bytes.NewReader(data)})
	if err != nil || ctx.Err() != nil {
		return "", ctx.Err()
	}
	// Check for a visible subject and a transparent background. Sampling a
	// bounded grid also rejects a completely blank export.
	var visible, clear bool
	for y := 0; y < config.Height; y += max(1, config.Height/128) {
		for x := 0; x < config.Width; x += max(1, config.Width/128) {
			_, _, _, alpha := img.At(x, y).RGBA()
			visible = visible || alpha > 0x8000
			clear = clear || alpha == 0
			if visible && clear {
				return "image/" + format, nil
			}
		}
	}
	return "", nil
}
