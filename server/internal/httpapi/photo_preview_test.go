package httpapi_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPNGAndWebPPreviewOrientation(t *testing.T) {
	t.Parallel()
	exif := []byte{
		'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0,
		0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
		0, 0, 0, 0,
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 4, 2))); err != nil {
		t.Fatal(err)
	}
	pngData := encoded.Bytes()
	pngChunk := binary.BigEndian.AppendUint32(nil, uint32(len(exif)))
	pngChunk = append(pngChunk, "eXIf"...)
	pngChunk = append(pngChunk, exif...)
	pngChunk = binary.BigEndian.AppendUint32(pngChunk, crc32.ChecksumIEEE(pngChunk[4:]))
	withPNGExif := bytes.Join([][]byte{pngData[:33], pngChunk, pngData[33:]}, nil)

	// A 4x2 lossless WebP. VP8X advertises the EXIF chunk that follows VP8L.
	webp, err := base64.StdEncoding.DecodeString("UklGRiIAAABXRUJQVlA4TBYAAAAvA0AAAA+w//Mf8x8VFAIIgIImov/x")
	if err != nil {
		t.Fatal(err)
	}
	extended := []byte{'V', 'P', '8', 'X', 10, 0, 0, 0, 8, 0, 0, 0, 3, 0, 0, 1, 0, 0}
	webpChunk := binary.LittleEndian.AppendUint32([]byte("EXIF"), uint32(len(exif)))
	withWebPExif := bytes.Join([][]byte{webp[:12], extended, webp[12:], webpChunk, exif}, nil)
	binary.LittleEndian.PutUint32(withWebPExif[4:8], uint32(len(withWebPExif)-8))

	for format, original := range map[string][]byte{"png": withPNGExif, "webp": withWebPExif} {
		t.Run(format, func(t *testing.T) {
			api := openGarage(t, t.TempDir(), devConfig(), "").handler
			owner := devLogin(t, api)
			saved := response[struct {
				Preview string `json:"photoPreviewUrl"`
			}](t, upload(t, api, owner, original), http.StatusOK)
			preview := request(api, "GET", saved.Preview, "", owner)
			requireStatus(t, preview, http.StatusOK)
			cfg, _, err := image.DecodeConfig(bytes.NewReader(preview.Body.Bytes()))
			if err != nil || cfg.Width != 2 || cfg.Height != 4 {
				t.Fatalf("preview orientation = %dx%d, %v", cfg.Width, cfg.Height, err)
			}
			if bytes.Contains(preview.Body.Bytes(), exif) {
				t.Fatal("preview retained EXIF data")
			}
		})
	}
}

func TestPrivateCarPreview(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	other := loginAs(t, api, 700123456)
	type carPhoto struct {
		URL     string `json:"photoUrl"`
		Preview string `json:"photoPreviewUrl"`
	}

	// JPEG from a phone held vertically, stored as landscape pixels with
	// orientation 6 (rotate 90 degrees clockwise) in the EXIF directory.
	pixels := image.NewGray(image.Rect(0, 0, 1620, 810))
	for i := range pixels.Pix {
		pixels.Pix[i] = byte(i*17 ^ (i >> 9))
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, pixels, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	jpegData := encoded.Bytes()
	orientation := []byte{
		0xff, 0xe1, 0, 34, 'E', 'x', 'i', 'f', 0, 0,
		'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0,
		0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
		0, 0, 0, 0,
	}
	xmp := []byte("http://ns.adobe.com/xap/1.0/\x00private")
	app1 := binary.BigEndian.AppendUint16([]byte{0xff, 0xe1}, uint16(len(xmp)+2))
	original := bytes.Join([][]byte{jpegData[:2], app1, xmp, orientation, jpegData[2:]}, nil)
	saved := response[carPhoto](t, upload(t, api, owner, original), http.StatusOK)
	if saved.Preview == "" || saved.Preview == saved.URL {
		t.Fatalf("missing preview URL: %+v", saved)
	}
	full := request(api, "GET", saved.URL+"&download=1", "", owner)
	requireStatus(t, full, http.StatusOK)
	if bytes.Equal(full.Body.Bytes(), original) || bytes.Contains(full.Body.Bytes(), []byte("Exif\x00\x00")) ||
		bytes.Contains(full.Body.Bytes(), []byte("private")) || !strings.HasPrefix(full.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal("the stored JPEG was not sanitized")
	}
	if fullCfg, err := jpeg.DecodeConfig(bytes.NewReader(full.Body.Bytes())); err != nil || fullCfg.Width != 810 || fullCfg.Height != 1620 {
		t.Fatalf("stored cover orientation = %+v, %v", fullCfg, err)
	}
	// Two rendered copies (card and sidebar) can ask for a cold preview together.
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- request(api, "GET", saved.Preview, "", owner) }()
	}
	preview, second := <-results, <-results
	requireStatus(t, preview, http.StatusOK)
	requireStatus(t, second, http.StatusOK)
	if !bytes.Equal(preview.Body.Bytes(), second.Body.Bytes()) {
		t.Fatal("concurrent preview requests returned different images")
	}
	if preview.Header().Get("Content-Type") != "image/jpeg" || preview.Header().Get("Cache-Control") != "private, no-store" ||
		preview.Header().Get("ETag") == full.Header().Get("ETag") || preview.Body.Len() >= len(original) ||
		bytes.Contains(preview.Body.Bytes(), []byte("Exif\x00\x00")) {
		t.Fatalf("unexpected preview headers or size: %v, %d >= %d", preview.Header(), preview.Body.Len(), len(original))
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(preview.Body.Bytes()))
	if err != nil || cfg.Width != 540 || cfg.Height != 1080 {
		t.Fatalf("preview did not preserve orientation and aspect ratio: %+v, %v", cfg, err)
	}
	t.Logf("oriented JPEG %d bytes, preview %d bytes", len(original), preview.Body.Len())
	requireStatus(t, request(api, "GET", saved.Preview, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", saved.Preview, "", other), http.StatusNotFound)
	requireStatus(t, request(api, "GET", saved.URL+"&download=1", "", other), http.StatusNotFound)
	requireStatus(t, request(api, "HEAD", saved.Preview, "", owner, "If-None-Match", preview.Header().Get("ETag")), http.StatusNotModified)
	files, err := os.ReadDir(filepath.Join(dir, "uploads", "users", "1", "cars", "1"))
	if err != nil || len(files) != 1 {
		t.Fatalf("expected only the original in backup storage: %v, %v", files, err)
	}

	storedPath := "users/1/cars/1/" + files[0].Name()
	oldTag := fmt.Sprintf(`"%x"`, sha256.Sum256([]byte(storedPath+"-preview-3")))
	refreshed := request(api, "GET", saved.Preview, "", owner, "If-None-Match", oldTag)
	requireStatus(t, refreshed, http.StatusOK)
	if !bytes.Equal(refreshed.Body.Bytes(), preview.Body.Bytes()) {
		t.Fatal("stale validator did not return the current preview")
	}

	// A fresh API with only the original on disk must serve the same preview.
	garage.close()
	api = openGarage(t, dir, devConfig(), "").handler
	owner = devLogin(t, api)
	rebuilt := request(api, "GET", saved.Preview, "", owner)
	requireStatus(t, rebuilt, http.StatusOK)
	if !bytes.Equal(rebuilt.Body.Bytes(), preview.Body.Bytes()) {
		t.Fatal("the existing original could not regenerate a preview")
	}

	pixel := image.NewNRGBA(image.Rect(0, 0, 4, 2))
	pixel.SetNRGBA(1, 1, color.NRGBA{R: 245, G: 95, A: 129})
	tiny := pngWithMetadata(t, pixel)
	replaced := response[carPhoto](t, upload(t, api, owner, tiny), http.StatusOK)
	smallPreview := request(api, "GET", replaced.URL, "", owner)
	requireStatus(t, smallPreview, http.StatusOK)
	decoded, err := png.Decode(bytes.NewReader(smallPreview.Body.Bytes()))
	if err != nil || replaced.Preview == saved.Preview || smallPreview.Header().Get("Content-Type") != "image/png" ||
		bytes.Contains(smallPreview.Body.Bytes(), []byte(privateImageMetadata)) || decoded.Bounds() != pixel.Bounds() {
		t.Fatalf("expected a sanitized PNG at original dimensions, headers %v, decode error %v", smallPreview.Header(), err)
	}
	_, _, _, alpha := decoded.At(1, 1).RGBA()
	_, _, _, clear := decoded.At(0, 0).RGBA()
	if alpha != 129*257 || clear != 0 {
		t.Fatalf("preview did not preserve transparent pixels: %d, %d", alpha, clear)
	}

	// A highly compressed JPEG can fit the upload byte limit even when
	// its dimensions exceed the maximum for generating a preview.
	var oversized bytes.Buffer
	if err := jpeg.Encode(&oversized, image.NewGray(image.Rect(0, 0, 6000, 5000)), nil); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, upload(t, api, owner, oversized.Bytes()), http.StatusUnprocessableEntity, "preview_unavailable", "file")
	kept := response[carPhoto](t, request(api, "GET", "/api/v1/cars/1", "", owner), http.StatusOK)
	if kept.URL != replaced.URL || kept.Preview != replaced.Preview {
		t.Fatal("an upload with an unavailable preview replaced the current cover")
	}
	files, err = os.ReadDir(filepath.Join(dir, "uploads", "users", "1", "cars", "1"))
	if err != nil || len(files) != 1 {
		t.Fatalf("unexpected files after rejecting the new cover: %v, %v", files, err)
	}
	removed := response[carPhoto](t, request(api, "DELETE", "/api/v1/cars/1/photo", "", owner), http.StatusOK)
	if removed.Preview != "" {
		t.Fatal("deleted car photo still has a preview URL")
	}
	requireStatus(t, request(api, "GET", saved.Preview, "", owner), http.StatusNotFound)
}
