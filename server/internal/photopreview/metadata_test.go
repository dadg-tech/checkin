package photopreview

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"
)

func TestStripMetadataDownscalesAndStripsJPEG(t *testing.T) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, 3000, 1200)), nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte("Exif\x00\x00II\x2a\x00\x08\x00\x00\x00\x00\x00\x00\x00")
	app1 := binary.BigEndian.AppendUint16([]byte{0xff, 0xe1}, uint16(len(exif)+2))
	data := bytes.Join([][]byte{buf.Bytes()[:2], app1, exif, buf.Bytes()[2:]}, nil)

	clean, mime, err := StripMetadata(t.Context(), data, "image/jpeg")
	if err != nil {
		t.Fatal(err)
	}
	if mime != "image/jpeg" || bytes.Contains(clean, []byte("Exif\x00\x00")) {
		t.Fatalf("unexpected sanitized JPEG: %s", mime)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(clean))
	if err != nil || cfg.Width != 2048 || cfg.Height != 819 {
		t.Fatalf("downscaled JPEG = %+v, %v", cfg, err)
	}
}

func TestStripMetadataOrientationAndFormats(t *testing.T) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, 200, 100)), nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte{
		0xff, 0xe1, 0, 34, 'E', 'x', 'i', 'f', 0, 0,
		'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0,
		0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
		0, 0, 0, 0,
	}
	oriented := bytes.Join([][]byte{buf.Bytes()[:2], exif, buf.Bytes()[2:]}, nil)
	clean, mime, err := StripMetadata(t.Context(), oriented, "image/jpeg")
	if err != nil || mime != "image/jpeg" {
		t.Fatalf("oriented JPEG: %v, %s", err, mime)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(clean))
	if err != nil || cfg.Width != 100 || cfg.Height != 200 {
		t.Fatalf("oriented JPEG size = %+v, %v", cfg, err)
	}

	var pngBuf bytes.Buffer
	img := image.NewNRGBA(image.Rect(0, 0, 4, 2))
	img.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 255})
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	text := []byte("tEXtprivate-metadata")
	chunk := binary.BigEndian.AppendUint32(nil, uint32(len(text)-4))
	chunk = append(chunk, text...)
	chunk = binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(text))
	pngData := bytes.Join([][]byte{pngBuf.Bytes()[:33], chunk, pngBuf.Bytes()[33:]}, nil)
	cleanPNG, pngMime, err := StripMetadata(t.Context(), pngData, "image/png")
	if err != nil || pngMime != "image/png" || bytes.Contains(cleanPNG, []byte("private-metadata")) {
		t.Fatalf("transparent PNG: %v, %s", err, pngMime)
	}
	decoded, err := png.Decode(bytes.NewReader(cleanPNG))
	if err != nil || decoded.Bounds().Dx() != 4 || decoded.Bounds().Dy() != 2 {
		t.Fatalf("transparent PNG decode = %v, %v", decoded, err)
	}
	if _, _, _, alpha := decoded.At(1, 0).RGBA(); alpha != 0 {
		t.Fatalf("transparent pixel alpha = %d", alpha)
	}

	var opaqueBuf bytes.Buffer
	if err := png.Encode(&opaqueBuf, image.NewGray(image.Rect(0, 0, 4, 2))); err != nil {
		t.Fatal(err)
	}
	_, opaqueMime, err := StripMetadata(t.Context(), opaqueBuf.Bytes(), "image/png")
	if err != nil || opaqueMime != "image/jpeg" {
		t.Fatalf("opaque PNG = %v, %s", err, opaqueMime)
	}

	webp, err := base64.StdEncoding.DecodeString("UklGRhwAAABXRUJQVlA4TBAAAAAvAQAAEA8Q8x/zH4yM6H8A")
	if err != nil {
		t.Fatal(err)
	}
	_, webpMime, err := StripMetadata(t.Context(), webp, "image/webp")
	if err != nil || webpMime != "image/png" {
		t.Fatalf("transparent WebP = %v, %s", err, webpMime)
	}
}
