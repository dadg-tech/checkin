package photopreview

import (
	"context"
	"io"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/uploads"
)

func PrepareParkingPhoto(ctx context.Context, src io.Reader) ([]byte, string, error) {
	data, err := io.ReadAll(io.LimitReader(src, domain.MaxParkingPhotoBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) > domain.MaxParkingPhotoBytes {
		return nil, "", uploads.ErrTooLarge
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/jpeg", "image/png", "image/webp":
		return StripMetadata(ctx, data, mime)
	default:
		return nil, "", ErrUnavailable
	}
}
