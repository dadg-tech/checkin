package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"mime"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

type testSymptom struct {
	domain.Symptom
	FileURL string `json:"fileUrl"`
}

func TestSymptomRecordingsArePrivateAndIdempotent(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	api := openGarage(t, dir, devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	upload := func(car string, cookie *http.Cookie, key, note string, data []byte) *httptest.ResponseRecorder {
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Set("Idempotency-Key", key)
			api.ServeHTTP(w, r)
		})
		return multipartRequest(t, handler, car+"/symptoms", cookie, "file", "from-phone.ogg", data, map[string]string{"note": note})
	}
	voice := []byte("OggS\x00voice")
	const note = "Звон <script>alert(1)</script> & вибрация"
	requireStatus(t, upload(a, alice, "", note, voice), 400)
	requireStatus(t, upload(a, alice, "retry", note, []byte("<html>")), 415)
	requireStatus(t, upload(a, alice, "retry", "   ", voice), 400)
	requireStatus(t, upload(a, alice, "retry", strings.Repeat("я", 501), voice), 400)
	requireStatus(t, upload(a, alice, "retry", note, nil), 415)
	requireStatus(t, request(api, "POST", a+"/odometer", `{"odometerKm":81000}`, alice), 201)
	first := response[testSymptom](t, upload(a, alice, "retry", note, voice), 201)
	requireStatus(t, request(api, "POST", a+"/odometer", `{"odometerKm":82000}`, alice), 201)
	retry := response[testSymptom](t, upload(a, alice, "retry", note, voice), 200)
	if first.ID == 0 || retry.ID != first.ID || retry.Date != domain.Today() || retry.Note != note ||
		retry.OdometerKm == nil || *retry.OdometerKm != 81000 || retry.ContentType != "audio/ogg" {
		t.Fatalf("bad snapshot: %+v, %+v", first, retry)
	}
	countUploads := func(want int) {
		t.Helper()
		files, err := filepath.Glob(filepath.Join(dir, "uploads", "users", "*", "cars", "*", "symptoms", "*"))
		if err != nil || len(files) != want {
			t.Fatalf("recordings = %v, want %d, err = %v", files, want, err)
		}
	}
	requireStatus(t, upload(a, alice, "retry", "Другой звук", voice), 409)
	requireStatus(t, upload(a, alice, "retry", note, []byte("OggS\x00different")), 409)
	countUploads(1)
	other := response[testSymptom](t, upload(b, bob, "retry", "Отдельная заметка", voice), 201)
	if other.OdometerKm != nil || other.ID == first.ID {
		t.Fatalf("unexpected entry for other car: %+v", other)
	}
	list := request(api, "GET", a+"/symptoms", "", alice)
	entries := response[itemsResponse[testSymptom]](t, list, 200).Items
	if len(entries) != 1 || entries[0].FileURL != first.FileURL || strings.Contains(list.Body.String(), "users/") {
		t.Fatalf("wrong list: %s", list.Body)
	}
	itemPath := fmt.Sprintf("/symptoms/%d", first.ID)
	for _, route := range []struct{ method, path string }{
		{"GET", "/symptoms"}, {"POST", "/symptoms"}, {"DELETE", itemPath},
		{"GET", itemPath + "/file"}, {"HEAD", itemPath + "/file"}, {"GET", "/symptom-report"},
	} {
		requireStatus(t, request(api, route.method, a+route.path, "", nil), 401)
		requireStatus(t, request(api, route.method, a+route.path, "", bob), 404)
	}
	requireStatus(t, request(api, "GET", b+itemPath+"/file", "", bob), 404)
	requireStatus(t, request(api, "DELETE", b+itemPath, "", bob), 404)
	file := request(api, "GET", first.FileURL, "", alice, "Range", "bytes=0-3")
	requireStatus(t, file, 206)
	if file.Header().Get("Content-Type") != "audio/ogg" || file.Header().Get("Cache-Control") != "private, no-store" || !bytes.Equal(file.Body.Bytes(), voice[:4]) {
		t.Fatalf("bad media response: %v, %q", file.Header(), file.Body.Bytes())
	}
	report := request(api, "GET", a+"/symptom-report", "", alice)
	requireStatus(t, report, 200)
	html := report.Body.String()
	if !strings.HasPrefix(report.Header().Get("Content-Disposition"), "attachment;") ||
		!strings.Contains(html, "data:audio/ogg;base64,"+base64.StdEncoding.EncodeToString(voice)) ||
		!strings.Contains(html, "81\u202f000 км") || !strings.Contains(html, "&lt;script&gt;") ||
		strings.Contains(html, "<script>") || strings.Contains(html, "Отдельная заметка") || strings.Contains(html, "users/") {
		t.Fatalf("bad report: %s", html)
	}
	audioDownload := request(api, "GET", first.FileURL+"?download=1", "", alice)
	requireStatus(t, audioDownload, 200)
	disposition, params, err := mime.ParseMediaType(audioDownload.Header().Get("Content-Disposition"))
	if err != nil || disposition != "attachment" || params["filename"] != "recording.ogg" {
		t.Fatalf("bad audio download disposition: %q %v", audioDownload.Header().Get("Content-Disposition"), err)
	}
	requireStatus(t, request(api, "DELETE", a+itemPath, "", alice), 204)
	requireStatus(t, request(api, "GET", first.FileURL, "", alice), 404)
	countUploads(1)
	requireStatus(t, request(api, "POST", b+"/archive", "", bob), 204)
	requireStatus(t, request(api, "DELETE", b, "", bob), 204)
	countUploads(0)
}

func TestSymptomPhotoIsServedAndEmbeddedInReport(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	path := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, cookie)[0].ID)
	photo := jpegWithMetadata(t, privateJPEGMarker)
	withKey := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Idempotency-Key", "photo")
		api.ServeHTTP(w, r)
	})
	created := response[testSymptom](t, multipartRequest(t, withKey, path+"/symptoms", cookie,
		"file", "noise.jpg", photo, map[string]string{"note": "Пятно на коврике"}), 201)
	if created.ContentType != "image/jpeg" || created.FileURL == "" {
		t.Fatalf("bad symptom photo: %+v", created)
	}
	file := request(api, "GET", created.FileURL, "", cookie)
	requireStatus(t, file, 200)
	if file.Header().Get("Content-Type") != "image/jpeg" ||
		file.Header().Get("Cache-Control") != "private, no-store" ||
		file.Header().Get("Content-Disposition") != "inline" ||
		bytes.Equal(file.Body.Bytes(), photo) || bytes.Contains(file.Body.Bytes(), []byte(privateJPEGMarker)) {
		t.Fatalf("bad photo response: %v", file.Header())
	}
	if _, _, err := image.DecodeConfig(bytes.NewReader(file.Body.Bytes())); err != nil {
		t.Fatalf("view response is not a valid image: %v", err)
	}
	download := request(api, "GET", created.FileURL+"?download=1", "", cookie)
	requireStatus(t, download, 200)
	disposition, params, err := mime.ParseMediaType(download.Header().Get("Content-Disposition"))
	if err != nil || disposition != "attachment" || params["filename"] != "recording.jpg" ||
		download.Header().Get("Content-Type") != "image/jpeg" ||
		download.Header().Get("Cache-Control") != "private, no-store" ||
		!bytes.Equal(download.Body.Bytes(), photo) {
		t.Fatalf("bad photo download: %v %v", download.Header(), err)
	}
	report := request(api, "GET", path+"/symptom-report", "", cookie)
	requireStatus(t, report, 200)
	html := report.Body.String()
	const prefix = `<img alt="Пятно на коврике" src="data:image/jpeg;base64,`
	start := strings.Index(html, prefix)
	if start < 0 || strings.Contains(html, base64.StdEncoding.EncodeToString(photo)) {
		t.Fatalf("photo missing from report or raw image embedded: %s", html)
	}
	start += len(prefix)
	end := strings.IndexByte(html[start:], '"')
	if end < 0 {
		t.Fatalf("unterminated image data URL: %s", html)
	}
	embedded, err := base64.StdEncoding.DecodeString(html[start : start+end])
	if err != nil || bytes.Contains(embedded, []byte(privateJPEGMarker)) {
		t.Fatalf("report embedded raw image metadata: %v", err)
	}
	if _, _, err := image.DecodeConfig(bytes.NewReader(embedded)); err != nil {
		t.Fatalf("report embedded an invalid image: %v", err)
	}
}
