package photopreview

import (
	"context"
	"image"
	"image/jpeg"
	"image/png"

	"golang.org/x/image/draw"

	"checkin/server/internal/domain"
)

const maxUploadEdge = 2048

// StripMetadata orients, downscales and re-encodes a supported photo without
// EXIF, GPS, XMP or comment metadata. Opaque images are stored as JPEG quality
// 84 and images with transparency as PNG; the longest edge is capped at 2048px.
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
	if orientation := photoOrientation(format, data); orientation >= 2 && orientation <= 8 {
		src = orientPreview(src, orientation)
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	if edge := max(w, h); edge > maxUploadEdge {
		dw := max(1, w*maxUploadEdge/edge)
		dh := max(1, h*maxUploadEdge/edge)
		dst := image.NewNRGBA(image.Rect(0, 0, dw, dh))
		draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
		src = dst
	}

	output := previewWriter{ctx: ctx, max: domain.MaxAttachmentBytes}
	if !opaqueImage(src) {
		contentType = "image/png"
		err = png.Encode(&output, src)
	} else {
		contentType = "image/jpeg"
		err = jpeg.Encode(&output, src, &jpeg.Options{Quality: 84})
	}
	if err != nil || ctx.Err() != nil {
		return nil, "", previewFailure(ctx)
	}
	return output.buf.Bytes(), contentType, nil
}

func opaqueImage(src image.Image) bool {
	if opaque, ok := src.(interface{ Opaque() bool }); ok {
		return opaque.Opaque()
	}
	b := src.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, a := src.At(x, y).RGBA(); a != 0xffff {
				return false
			}
		}
	}
	return true
}
