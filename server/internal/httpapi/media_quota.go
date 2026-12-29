package httpapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

var errMediaQuotaExceeded = errors.New("car media quota exceeded")

type carMediaUsageRepo interface {
	CarMediaUsage(ctx context.Context) (store.MediaUsage, error)
}

func mediaQuotaLimit(key string) int64 {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return 0
	}
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || value < 0 {
		return 0
	}
	return value
}

// checkCarMediaQuota rejects an upload that would exceed the configured
// per-car byte or file limits. Zero disables the corresponding limit.
// replacingPhoto excludes the current cover photo, which the upload replaces.
func checkCarMediaQuota(ctx context.Context, scope domain.CarScope, repo any, files *media, incomingBytes, incomingFiles int64, replacingPhoto bool) error {
	maxBytes := mediaQuotaLimit("CHECKIN_MAX_CAR_MEDIA_BYTES")
	maxFiles := mediaQuotaLimit("CHECKIN_MAX_CAR_MEDIA_FILES")
	if maxBytes == 0 && maxFiles == 0 {
		return nil
	}
	usageRepo, ok := repo.(carMediaUsageRepo)
	if !ok {
		return nil
	}
	usage, err := usageRepo.CarMediaUsage(ctx)
	if err != nil {
		return err
	}
	var photoBytes int64
	if usage.PhotoPath != "" && files != nil {
		if file, err := files.openCarPhoto(scope, usage.PhotoPath); err == nil {
			if size, err := file.Seek(0, io.SeekEnd); err == nil {
				photoBytes = size
			}
			file.Close()
		}
	}
	currentBytes := usage.Bytes + photoBytes
	currentFiles := usage.Files
	if replacingPhoto && usage.PhotoPath != "" {
		currentBytes -= photoBytes
		currentFiles--
	}
	if maxBytes > 0 && currentBytes+incomingBytes > maxBytes {
		return errMediaQuotaExceeded
	}
	if maxFiles > 0 && currentFiles+incomingFiles > maxFiles {
		return errMediaQuotaExceeded
	}
	return nil
}

func enforceMediaQuota(w http.ResponseWriter, r *http.Request, files *media, incomingBytes, incomingFiles int64, replacingPhoto bool) bool {
	scope := carRequest(r)
	err := checkCarMediaQuota(r.Context(), scope.CarScope, scope.garage, files, incomingBytes, incomingFiles, replacingPhoto)
	if err == nil {
		return true
	}
	writeMediaQuotaError(w, r, err)
	return false
}

func writeMediaQuotaError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, errMediaQuotaExceeded) {
		sendError(w, http.StatusRequestEntityTooLarge, "media_quota_exceeded", "Достигнут лимит хранилища для этого автомобиля. Удалите лишние файлы и попробуйте снова.", "file")
		return
	}
	internalError(w, r, err)
}
