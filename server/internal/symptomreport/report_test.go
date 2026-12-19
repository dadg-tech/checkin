package symptomreport_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/jpeg"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/symptomreport"
	"checkin/server/internal/uploads"
)

func jpegWithMarker(t *testing.T, marker string) []byte {
	t.Helper()
	pixels := image.NewGray(image.Rect(0, 0, 32, 24))
	for i := range pixels.Pix {
		pixels.Pix[i] = byte(i*11 ^ i>>2)
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, pixels, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	data := encoded.Bytes()
	payload := []byte(marker)
	size := len(payload) + 2
	segment := []byte{0xff, 0xfe, byte(size >> 8), byte(size)}
	segment = append(segment, payload...)
	return bytes.Join([][]byte{data[:2], segment, data[2:]}, nil)
}

func TestWriteStripsImageMetadata(t *testing.T) {
	t.Parallel()
	files := uploads.NewLocal(t.TempDir())
	const marker = "EXIF-SECRET-GPS-12345"
	original := jpegWithMarker(t, marker)
	if _, err := files.Put("symptoms/photo.jpg", bytes.NewReader(original), domain.MaxAttachmentBytes); err != nil {
		t.Fatal(err)
	}
	entries := []domain.Symptom{{
		ID: 1, Date: domain.Today(), Note: "Фото",
		FilePath: "symptoms/photo.jpg", ContentType: "image/jpeg",
	}}
	var out bytes.Buffer
	if err := symptomreport.Write(context.Background(), &out, files, "BMW", entries); err != nil {
		t.Fatal(err)
	}
	html := out.String()
	if strings.Contains(html, base64.StdEncoding.EncodeToString(original)) {
		t.Fatal("report embedded the original image bytes")
	}
	const prefix = `src="data:image/jpeg;base64,`
	start := strings.Index(html, prefix)
	if start < 0 {
		t.Fatalf("missing embedded image: %s", html)
	}
	start += len(prefix)
	end := strings.IndexByte(html[start:], '"')
	if end < 0 {
		t.Fatalf("unterminated image data URL: %s", html)
	}
	embedded, err := base64.StdEncoding.DecodeString(html[start : start+end])
	if err != nil {
		t.Fatalf("decode embedded image: %v", err)
	}
	if bytes.Contains(embedded, []byte(marker)) || bytes.Equal(embedded, original) {
		t.Fatal("report embedded image retained metadata")
	}
	if _, err := jpeg.DecodeConfig(bytes.NewReader(embedded)); err != nil {
		t.Fatalf("report embedded an invalid image: %v", err)
	}

	if !strings.Contains(html, "img-src data:") {
		t.Fatalf("report CSP blocks embedded images: %s", html)
	}

	// Unrenderable image data fails closed without leaking raw bytes or aborting the report.
	brokenBytes := []byte{0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 'E', 'X', 'I', 'F', '-', 'R', 'A', 'W'}
	if _, err := files.Put("symptoms/broken.jpg", bytes.NewReader(brokenBytes), domain.MaxAttachmentBytes); err != nil {
		t.Fatal(err)
	}
	brokenEntries := []domain.Symptom{{
		ID: 2, Date: domain.Today(), Note: "Битая",
		FilePath: "symptoms/broken.jpg", ContentType: "image/jpeg",
	}}
	var broken bytes.Buffer
	if err := symptomreport.Write(context.Background(), &broken, files, "BMW", brokenEntries); err != nil {
		t.Fatalf("expected unrenderable image to degrade safely, got err: %v", err)
	}
	brokenHTML := broken.String()
	if strings.Contains(brokenHTML, base64.StdEncoding.EncodeToString(brokenBytes)) || strings.Contains(brokenHTML, "<img ") {
		t.Fatalf("unrenderable image leaked into report: %s", brokenHTML)
	}
	if !strings.Contains(brokenHTML, "Фото недоступно в отчёте.") {
		t.Fatalf("missing fallback notice in report: %s", brokenHTML)
	}
}
