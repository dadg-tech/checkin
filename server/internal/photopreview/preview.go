// Package photopreview renders bounded, metadata-free image previews.
package photopreview

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"time"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	previewEdge    = 1080
	previewTimeout = 5 * time.Second
)

const Timeout = previewTimeout

var (
	// DecodeSlot bounds peak memory across car covers, attachment previews,
	// studio uploads, workshop media and symptom report images.
	DecodeSlot     = make(chan struct{}, 1)
	ErrUnavailable = errors.New("image preview unavailable")
)

// Preview holds a sanitized JPEG or PNG rendering stripped of source metadata.
type Preview struct {
	Data        []byte
	ContentType string
}

type previewReader struct {
	ctx context.Context
	src io.Reader
}

func (r previewReader) Read(out []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.src.Read(out)
}

type previewWriter struct {
	ctx context.Context
	max int
	buf bytes.Buffer
}

func (w *previewWriter) Write(data []byte) (int, error) {
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	if len(data) > w.max-w.buf.Len() {
		return 0, ErrUnavailable
	}
	return w.buf.Write(data)
}

// Make decodes an image and re-encodes it without EXIF, GPS, XMP or comment
// metadata. It fails closed on corrupt or unsupported input.
func Make(ctx context.Context, file io.ReaderAt, byteLimit int64) (Preview, error) {
	ctx, cancel := context.WithTimeout(ctx, previewTimeout)
	defer cancel()
	select {
	case DecodeSlot <- struct{}{}:
		defer func() { <-DecodeSlot }()
	case <-ctx.Done():
		return Preview{}, ctx.Err()
	}

	data, err := io.ReadAll(previewReader{ctx, io.NewSectionReader(file, 0, byteLimit+1)})
	if err != nil || int64(len(data)) > byteLimit {
		return Preview{}, previewFailure(ctx)
	}
	src, format, err := decodePhoto(ctx, data)
	if err != nil {
		return Preview{}, err
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	edge := max(w, h, previewEdge)
	dst := image.NewNRGBA(image.Rect(0, 0, max(1, w*previewEdge/edge), max(1, h*previewEdge/edge)))
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
	dst = orientPreview(dst, photoOrientation(format, data))

	output := previewWriter{ctx: ctx, max: 1 << 20}
	contentType := "image/jpeg"
	if dst.Opaque() {
		err = jpeg.Encode(&output, dst, &jpeg.Options{Quality: 82})
	} else {
		// Keep alpha for studio covers. At 1080 px even RGBA PNG is bounded.
		contentType = "image/png"
		output.max = 5 << 20
		encoder := png.Encoder{CompressionLevel: png.BestSpeed}
		err = encoder.Encode(&output, dst)
	}
	if err != nil || ctx.Err() != nil {
		return Preview{}, previewFailure(ctx)
	}
	return Preview{Data: bytes.Clone(output.buf.Bytes()), ContentType: contentType}, nil
}

func decodePhoto(ctx context.Context, data []byte) (image.Image, string, error) {
	cfg, format, err := image.DecodeConfig(previewReader{ctx, bytes.NewReader(data)})
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || max(cfg.Width, cfg.Height) > 10_000 {
		return nil, "", previewFailure(ctx)
	}
	// Allow 24 MP phone JPEGs. PNG and WebP can need more memory per pixel.
	maxPixels := 16_000_000
	switch format {
	case "jpeg":
		maxPixels = 25_000_000
	case "png", "webp":
	default:
		return nil, "", ErrUnavailable
	}
	if cfg.Width > maxPixels/cfg.Height {
		return nil, "", ErrUnavailable
	}
	src, _, err := image.Decode(previewReader{ctx, bytes.NewReader(data)})
	if err != nil || ctx.Err() != nil {
		return nil, "", previewFailure(ctx)
	}
	return src, format, nil
}

func previewFailure(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return ErrUnavailable
}
