package photopreview

import (
	"context"
	"image/jpeg"
	"image/png"

	"checkin/server/internal/domain"
)

// StripMetadata re-encodes supported photos at their original resolution.
func StripMetadata(ctx context.Context, data []byte, contentType string) ([]byte, string, error) {
	switch contentType {
	case "image/jpeg", "image/png", "image/webp":
	default:
		return data, contentType, nil
	}

	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	select {
	case DecodeSlot <- struct{}{}:
		defer func() { <-DecodeSlot }()
	case <-ctx.Done():
		return nil, "", ctx.Err()
	}

	src, format, err := decodePhoto(ctx, data)
	if err != nil {
		return nil, "", err
	}
	if contentType != "image/"+format {
		return nil, "", ErrUnavailable
	}
	preserveAlpha := false
	orientation := photoOrientation(format, data)
	if format != "jpeg" || (orientation >= 2 && orientation <= 8) {
		oriented := orientPreview(src, orientation)
		preserveAlpha = !oriented.Opaque()
		src = oriented
	}
	output := previewWriter{ctx: ctx, max: domain.MaxAttachmentBytes}
	if format == "png" || preserveAlpha {
		contentType = "image/png"
		err = png.Encode(&output, src)
	} else {
		contentType = "image/jpeg"
		err = jpeg.Encode(&output, src, &jpeg.Options{Quality: 92})
	}
	if err != nil || ctx.Err() != nil {
		return nil, "", previewFailure(ctx)
	}
	return output.buf.Bytes(), contentType, nil
}
