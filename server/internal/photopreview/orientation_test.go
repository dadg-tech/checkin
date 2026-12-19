package photopreview

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"testing"

	"golang.org/x/image/tiff"
)

func TestOrientationPixels(t *testing.T) {
	src := image.NewNRGBA(image.Rect(4, 7, 7, 9))
	for i := range 6 {
		src.SetNRGBA(4+i%3, 7+i/3, color.NRGBA{R: byte('a' + i), A: byte(i * 30)})
	}
	for orientation, want := range map[uint16]string{
		0: "abcdef", 1: "abcdef", 2: "cbafed", 3: "fedcba", 4: "defabc",
		5: "adbecf", 6: "daebfc", 7: "fcebda", 8: "cfbead", 9: "abcdef",
	} {
		got := orientPreview(src, orientation)
		width := 3
		if orientation >= 5 && orientation <= 8 {
			width = 2
		}
		if got.Bounds().Size() != image.Pt(width, 6/width) {
			t.Fatalf("orientation %d: %v", orientation, got.Bounds())
		}
		for i, c := range []byte(want) {
			pixel := got.NRGBAAt(got.Rect.Min.X+i%width, got.Rect.Min.Y+i/width)
			if pixel.R != c || pixel.A != (c-'a')*30 {
				t.Fatalf("orientation %d pixel %d: %v, want %c with original alpha", orientation, i, pixel, c)
			}
		}
	}
}

func TestStripJPEGOrientationAfterXMP(t *testing.T) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, 7, 3)), nil); err != nil {
		t.Fatal(err)
	}
	data := append([]byte(nil), buf.Bytes()[:2]...)
	for _, segment := range [][]byte{
		[]byte("http://ns.adobe.com/xap/1.0/\x00private"),
		{'E', 'x', 'i', 'f', 0, 0, 'M', 'M', 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0},
	} {
		data = binary.BigEndian.AppendUint16(append(data, 0xff, 0xe1), uint16(len(segment)+2))
		data = append(data, segment...)
	}
	data = append(data, buf.Bytes()[2:]...)
	clean, mime, err := StripMetadata(t.Context(), data, "image/jpeg")
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(clean))
	if err != nil || mime != "image/jpeg" || cfg.Width != 3 || cfg.Height != 7 || bytes.Contains(clean, []byte("private")) || bytes.Contains(clean, []byte("Exif")) {
		t.Fatalf("unexpected sanitized JPEG: %s %dx%d %v", mime, cfg.Width, cfg.Height, err)
	}
}

func TestRejectTIFFEvenWithDecoderRegistered(t *testing.T) {
	var buf bytes.Buffer
	if err := tiff.Encode(&buf, image.NewGray(image.Rect(0, 0, 4, 2)), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := Make(t.Context(), bytes.NewReader(buf.Bytes()), int64(buf.Len())); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("TIFF preview: %v", err)
	}
	if _, _, err := StripMetadata(t.Context(), buf.Bytes(), "image/jpeg"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("TIFF labeled JPEG: %v", err)
	}
}
