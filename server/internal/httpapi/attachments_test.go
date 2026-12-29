package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/jpeg"
	"image/png"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const privateImageMetadata = "Comment\x00private-coordinate"

func pngWithMetadata(t *testing.T, pixels image.Image) []byte {
	t.Helper()
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, pixels); err != nil {
		t.Fatal(err)
	}
	metadata := []byte("tEXt" + privateImageMetadata)
	chunk := binary.BigEndian.AppendUint32(nil, uint32(len(privateImageMetadata)))
	chunk = append(chunk, metadata...)
	chunk = binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(metadata))
	data := encoded.Bytes()
	return bytes.Join([][]byte{data[:33], chunk, data[33:]}, nil)
}

func jpegWithGPS(t *testing.T, width, height int) []byte {
	t.Helper()
	// TIFF IFD0 points to a GPS IFD containing a north latitude reference.
	exif := []byte("Exif\x00\x00II\x2a\x00\x08\x00\x00\x00" +
		"\x01\x00\x25\x88\x04\x00\x01\x00\x00\x00\x1a\x00\x00\x00\x00\x00\x00\x00" +
		"\x01\x00\x01\x00\x02\x00\x02\x00\x00\x00N\x00\x00\x00\x00\x00\x00\x00")
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, image.NewGray(image.Rect(0, 0, width, height)), nil); err != nil {
		t.Fatal(err)
	}
	app1 := binary.BigEndian.AppendUint16([]byte{0xff, 0xe1}, uint16(len(exif)+2))
	return bytes.Join([][]byte{encoded.Bytes()[:2], app1, exif, encoded.Bytes()[2:]}, nil)
}

func TestAttachmentPrivateRepresentations(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	api := garage.handler
	const memberTelegramID = 199
	owner, other := devLogin(t, api), loginAs(t, api, memberTelegramID)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	expense := response[testExpense](t, request(api, "POST", car+"/expenses", fuelExpense, owner), http.StatusCreated)
	upload := func(name string, data []byte) completeAttachment {
		t.Helper()
		return response[completeAttachment](t, multipartRequest(t, api, car+"/attachments", owner, "file", name, data,
			map[string]string{"expenseId": fmt.Sprint(expense.ID)}), http.StatusCreated)
	}
	checkDownload := func(url, name, contentType string, data []byte) {
		t.Helper()
		download := request(api, "GET", url, "", owner)
		requireStatus(t, download, http.StatusOK)
		disposition, params, err := mime.ParseMediaType(download.Header().Get("Content-Disposition"))
		if err != nil || disposition != "attachment" || params["filename"] != name ||
			download.Header().Get("Cache-Control") != "private, no-store" || download.Header().Get("X-Content-Type-Options") != "nosniff" ||
			download.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" ||
			download.Header().Get("Content-Type") != contentType || data != nil && !bytes.Equal(download.Body.Bytes(), data) {
			t.Fatalf("unexpected download headers or body: %v", download.Header())
		}
	}

	original := pngWithMetadata(t, image.NewGray(image.Rect(0, 1600, 1600, 2400)))
	imageFile := upload("чек.png", original)
	preview := request(api, "GET", imageFile.FileURL, "", owner)
	requireStatus(t, preview, http.StatusOK)
	config, format, err := image.DecodeConfig(bytes.NewReader(preview.Body.Bytes()))
	if err != nil || format != "jpeg" || config.Width != 1080 || config.Height != 540 ||
		preview.Header().Get("Content-Type") != "image/jpeg" || preview.Header().Get("Content-Disposition") != "inline" ||
		preview.Header().Get("Content-Security-Policy") != "default-src 'none'" ||
		preview.Header().Get("Cache-Control") != "private, no-store" || bytes.Contains(preview.Body.Bytes(), []byte(privateImageMetadata)) {
		t.Fatalf("unexpected preview: %+v %s %v, headers %v", config, format, err, preview.Header())
	}
	originalURL := imageFile.FileURL + "?download=1"
	checkDownload(originalURL, "чек.jpg", "image/jpeg", nil)
	full := request(api, "GET", originalURL, "", owner)
	fullImage, err := jpeg.Decode(bytes.NewReader(full.Body.Bytes()))
	if err != nil || fullImage.Bounds().Dx() != 1600 || fullImage.Bounds().Dy() != 800 ||
		bytes.Contains(full.Body.Bytes(), []byte(privateImageMetadata)) {
		t.Fatalf("unexpected saved JPEG: %v", err)
	}

	jpegData := jpegWithGPS(t, 1600, 800)
	photo := upload("чек.jpg", jpegData)
	saved := request(api, "GET", photo.FileURL+"?download=1", "", owner)
	requireStatus(t, saved, http.StatusOK)
	clean, err := jpeg.Decode(bytes.NewReader(saved.Body.Bytes()))
	if err != nil || clean.Bounds().Dx() != 1600 || clean.Bounds().Dy() != 800 ||
		bytes.Contains(saved.Body.Bytes(), []byte("Exif\x00\x00")) {
		t.Fatalf("unexpected saved JPEG: %v", err)
	}
	requireStatus(t, request(api, "GET", originalURL, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", originalURL, "", other, "If-None-Match", "*"), http.StatusNotFound)
	ownerUser, err := garage.db.EnsureUserWithDefaultCar(t.Context(), ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	invite, _, err := garage.db.CreateFamilyInvite(t.Context(), ownerUser.ID, carID, "file-access")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.AdmitGarageMember(t.Context(), memberTelegramID, "Member", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}
	memberDownload := request(api, "GET", originalURL, "", other)
	requireStatus(t, memberDownload, http.StatusOK)
	member := memberID(t, garage.db, memberTelegramID)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/family/members/%d", car, member), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", originalURL, "", other, "If-None-Match", memberDownload.Header().Get("ETag")), http.StatusNotFound)

	broken := original[:33]
	reject := func(data []byte) {
		t.Helper()
		requireErrorCode(t, multipartRequest(t, api, car+"/attachments", owner, "file", "invalid.png", data,
			map[string]string{"expenseId": fmt.Sprint(expense.ID)}), 422, "invalid_attachment", "file")
	}
	reject(broken)
	legacy := upload("старый.png", original)
	legacyPath := "attachments/legacy.png"
	if err := os.MkdirAll(filepath.Join(dir, "uploads", "attachments"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "uploads", legacyPath), broken, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), "UPDATE attachments SET file_path = ? WHERE id = ?", legacyPath, legacy.ID); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "GET", legacy.FileURL, "", owner), 422, "preview_unavailable", "")
	checkDownload(legacy.FileURL+"?download=1", "старый.jpg", "image/jpeg", broken)

	overPixelLimit := pngWithMetadata(t, image.NewGray(image.Rect(0, 0, 4001, 4000)))
	reject(overPixelLimit)

	pdf := []byte("%PDF-1.4\nprivate invoice\n")
	document := upload("заказ-наряд.pdf", pdf)
	checkDownload(document.FileURL, "заказ-наряд.pdf", "application/pdf", pdf)

	// A restored path can refer to a symlink, but it cannot open an upload
	// outside the recorded attachment directory.
	if err := os.WriteFile(filepath.Join(dir, "uploads", "outside.pdf"), pdf, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../outside.pdf", filepath.Join(dir, "uploads", "attachments", "link.pdf")); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), "UPDATE attachments SET file_path = 'attachments/link.pdf' WHERE id = ?", document.ID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", document.FileURL, "", owner), http.StatusNotFound)
}

func TestAttachmentRetry(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	api := openGarage(t, dir, devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	const key = "save-receipt"
	const pdf = "%PDF-1.4\nfile-1\n"
	const name = "receipt.pdf"
	expense := func(car string, cookie *http.Cookie, k string) int64 {
		return response[testExpense](t, request(api, "POST", car+"/expenses", fuelExpense, cookie, "Idempotency-Key", k), http.StatusCreated).ID
	}
	id := expense(a, alice, key)
	other := expense(a, alice, "other")
	theirs := expense(b, bob, key)
	upload := func(car string, cookie *http.Cookie, id int64, k, filename, content string) *httptest.ResponseRecorder {
		return multipartCompleteRequest(t, api, car+"/attachments", cookie,
			[]struct{ k, v string }{{"expenseId", fmt.Sprint(id)}},
			[]multipartFile{{field: "file", name: filename, content: []byte(content)}},
			"Idempotency-Key", k)
	}
	retry := func() *httptest.ResponseRecorder { return upload(a, alice, id, key, name, pdf) }

	requireErrorCode(t, upload(a, alice, id, strings.Repeat("x", 129), name, pdf), 400, "validation_error", "Idempotency-Key")
	requireStatus(t, upload(a, alice, theirs, key, name, pdf), http.StatusNotFound)
	requireStatus(t, upload(a, bob, id, key, name, pdf), http.StatusNotFound)

	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- retry() }()
	}
	first, second := <-results, <-results
	if first.Code == http.StatusOK {
		first, second = second, first
	}
	created := response[completeAttachment](t, first, http.StatusCreated)
	replayed := response[completeAttachment](t, second, http.StatusOK)
	if created.ID == 0 || created.ID != replayed.ID || created.FileURL != replayed.FileURL {
		t.Fatalf("different attachments after retry: %+v and %+v", created, replayed)
	}
	requireStatus(t, retry(), http.StatusOK)
	requireErrorCode(t, upload(a, alice, other, key, name, pdf), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, upload(a, alice, id, key, "else.pdf", pdf), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, upload(a, alice, id, key, name, "%PDF-1.4\nfile-2\n"), 400, "validation_error", "Idempotency-Key")
	requireStatus(t, upload(b, bob, theirs, key, name, pdf), http.StatusCreated)
	if got := countAttachmentFiles(t, dir); got != 1 {
		t.Fatalf("files remaining after retries: %d, want 1", got)
	}

	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/attachments/%d", a, created.ID), "", alice), http.StatusNoContent)
	requireErrorCode(t, retry(), 400, "validation_error", "Idempotency-Key")
	if got := countAttachmentFiles(t, dir); got != 0 {
		t.Fatalf("files remaining after delete and retry: %d, want 0", got)
	}
	// Older clients can still attach the same file twice intentionally.
	for range 2 {
		requireStatus(t, upload(a, alice, id, "", name, pdf), http.StatusCreated)
	}
}

func attachmentJPEG(t *testing.T) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := jpeg.Encode(&out, image.NewGray(image.Rect(0, 0, 32, 24)), &jpeg.Options{Quality: 92}); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestTransparentWebPAttachmentRetryAndDownload(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	car := carPath(listCars(t, api, cookie)[0].ID)
	expense := response[testExpense](t, request(api, "POST", car+"/expenses", fuelExpense, cookie), http.StatusCreated)
	// Lossless 2x1 WebP, with a red pixel followed by a transparent pixel.
	data, err := base64.StdEncoding.DecodeString("UklGRhwAAABXRUJQVlA4TBAAAAAvAQAAEA8Q8x/zH4yM6H8A")
	if err != nil {
		t.Fatal(err)
	}
	upload := func() *httptest.ResponseRecorder {
		return multipartCompleteRequest(t, api, car+"/attachments", cookie,
			[]struct{ k, v string }{{"expenseId", fmt.Sprint(expense.ID)}},
			[]multipartFile{{field: "file", name: ";", content: data}}, "Idempotency-Key", "transparent-webp")
	}
	item := response[completeAttachment](t, upload(), http.StatusCreated)
	replayed := response[completeAttachment](t, upload(), http.StatusOK)
	if item.ID != replayed.ID || item.OriginalName != "receipt.webp" || item.ContentType != "image/png" {
		t.Fatalf("unexpected attachment or replay: %+v, %+v", item, replayed)
	}
	download := request(api, "GET", item.FileURL+"?download=1", "", cookie)
	requireStatus(t, download, http.StatusOK)
	_, params, err := mime.ParseMediaType(download.Header().Get("Content-Disposition"))
	if err != nil || params["filename"] != "receipt.png" || download.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("unexpected download headers: %v", download.Header())
	}
	decoded, err := png.Decode(bytes.NewReader(download.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, alpha := decoded.At(1, 0).RGBA(); alpha != 0 {
		t.Fatalf("pixel alpha = %d, want 0", alpha)
	}
}
