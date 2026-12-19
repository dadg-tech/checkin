package photopreview_test

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"testing"

	"checkin/server/internal/photopreview"
)

func TestMakeStripsMetadataAndFailsClosed(t *testing.T) {
	t.Parallel()
	pixels := image.NewGray(image.Rect(0, 0, 32, 24))
	for i := range pixels.Pix {
		pixels.Pix[i] = byte(i*7 ^ i>>3)
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, pixels, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	const marker = "EXIF-SECRET-GPS-12345"
	payload := []byte(marker)
	size := len(payload) + 2
	segment := []byte{0xff, 0xfe, byte(size >> 8), byte(size)}
	segment = append(segment, payload...)
	data := encoded.Bytes()
	original := bytes.Join([][]byte{data[:2], segment, data[2:]}, nil)

	preview, err := photopreview.Make(context.Background(), bytes.NewReader(original), 10<<20)
	if err != nil {
		t.Fatal(err)
	}
	if preview.ContentType != "image/jpeg" || bytes.Contains(preview.Data, []byte(marker)) {
		t.Fatalf("unexpected preview: %s", preview.ContentType)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(preview.Data))
	if err != nil || cfg.Width != 32 || cfg.Height != 24 {
		t.Fatalf("preview dimensions = %+v, %v", cfg, err)
	}

	corrupt := append(append([]byte(nil), original[:len(original)/3]...), []byte(marker)...)
	if _, err := photopreview.Make(context.Background(), bytes.NewReader(corrupt), 10<<20); !errors.Is(err, photopreview.ErrUnavailable) {
		t.Fatalf("corrupt preview error = %v, want ErrUnavailable", err)
	}
}
