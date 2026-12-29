package httpapi_test

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func upload(t *testing.T, api http.Handler, cookie *http.Cookie, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, err := form.CreateFormFile("file", "claimed.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(data); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	return request(api, "POST", "/api/v1/cars/1/photo", body.String(), cookie, "Content-Type", form.FormDataContentType())
}

func TestCarProfileAndPhoto(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	api := openGarage(t, dir, devConfig(), "").handler
	cookie := devLogin(t, api)
	initial := response[testCar](t, request(api, "GET", "/api/v1/cars/1", "", cookie), http.StatusOK)
	if initial.ID != 1 || initial.Name != "Мой автомобиль" || initial.PhotoURL != nil || initial.OdometerUpdatedAt != nil {
		t.Fatalf("unexpected default car: %+v", initial)
	}
	updated := response[testCar](t, request(api, "PATCH", "/api/v1/cars/1",
		`{"name":" VW Tiguan ","spec":"2.0 TSI","plate":"А 418 МР 777","photoFocalY":55,"photoStyle":"studio"}`, cookie), http.StatusOK)
	if updated.Name != "VW Tiguan" || updated.Spec != "2.0 TSI" || updated.Plate != "А 418 МР 777" ||
		updated.PhotoFocalY != 55 || updated.PhotoStyle != "studio" {
		t.Fatalf("unexpected car profile: %+v", updated)
	}
	requireStatus(t, request(api, "PATCH", "/api/v1/cars/1", `{"name":"  "}`, cookie), http.StatusBadRequest)
	requireStatus(t, request(api, "GET", "/api/v1/cars/1/photo", "", cookie), http.StatusNotFound)
	requireStatus(t, upload(t, api, cookie, []byte("not an image")), http.StatusUnsupportedMediaType)
	requireStatus(t, upload(t, api, cookie, make([]byte, (8<<20)+1)), http.StatusRequestEntityTooLarge)

	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	saved := response[testCar](t, upload(t, api, cookie, photo.Bytes()), http.StatusOK)
	if saved.PhotoURL == nil || !strings.HasPrefix(*saved.PhotoURL, "/api/v1/cars/1/photo?v=") || saved.PhotoStyle != updated.PhotoStyle {
		t.Fatalf("unexpected car after photo upload: %+v", saved)
	}
	download := request(api, "GET", *saved.PhotoURL+"&download=1", "", cookie)
	requireStatus(t, download, http.StatusOK)
	if download.Header().Get("Content-Type") != "image/png" ||
		download.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("unexpected photo response headers: %v", download.Header())
	}
	if decoded, err := png.Decode(bytes.NewReader(download.Body.Bytes())); err != nil || decoded.Bounds().Dx() != 2 || decoded.Bounds().Dy() != 2 {
		t.Fatalf("sanitized photo = %v, %v", decoded, err)
	}
	requireStatus(t, request(api, "GET", *saved.PhotoURL, "", nil), http.StatusUnauthorized)

	replacement := response[testCar](t, upload(t, api, cookie, photo.Bytes()), http.StatusOK)
	if replacement.PhotoURL == nil || *replacement.PhotoURL == *saved.PhotoURL {
		t.Fatal("replacement did not update photo URL")
	}
	photoDir := filepath.Join(dir, "uploads", "users", "1", "cars", "1")
	entries, err := os.ReadDir(photoDir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("photo upload remnants: %v, %v", entries, err)
	}

	removed := response[testCar](t, request(api, "DELETE", "/api/v1/cars/1/photo", "", cookie), http.StatusOK)
	if removed.PhotoURL != nil {
		t.Fatalf("photo URL after deletion: %v", removed.PhotoURL)
	}
	requireStatus(t, request(api, "GET", "/api/v1/cars/1/photo", "", cookie), http.StatusNotFound)
	entries, err = os.ReadDir(photoDir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("photo deletion remnants: %v, %v", entries, err)
	}
}

func TestFrontendFallback(t *testing.T) {
	t.Parallel()
	dist := t.TempDir()
	files := map[string]string{
		"index.html":           "<html>garage</html>",
		"app.js":               "console.log('garage')",
		"sw.js":                "self.addEventListener('fetch', () => {})",
		"registerSW.js":        "navigator.serviceWorker.register('/sw.js')",
		"manifest.webmanifest": `{"name":"Чек-ин"}`,
		"assets/main-abc.js":   "console.log('hashed')",
	}
	for name, data := range files {
		full := filepath.Join(dist, name)
		if err := os.MkdirAll(filepath.Dir(full), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	api := openGarage(t, t.TempDir(), devConfig(), dist).handler
	spa := request(api, "GET", "/journal", "", nil)
	requireStatus(t, spa, http.StatusOK)
	if spa.Body.String() != "<html>garage</html>" || spa.Header().Get("Cache-Control") != "no-cache" ||
		spa.Header().Get("X-Robots-Tag") != "noindex, nofollow, noarchive" {
		t.Fatalf("unexpected SPA fallback: body=%q cache=%q robots=%q", spa.Body.String(), spa.Header().Get("Cache-Control"), spa.Header().Get("X-Robots-Tag"))
	}
	root := request(api, "GET", "/", "", nil)
	requireStatus(t, root, http.StatusOK)
	if root.Body.String() != "<html>garage</html>" || root.Header().Get("X-Robots-Tag") != "" {
		t.Fatalf("root document: body=%q robots=%q", root.Body.String(), root.Header().Get("X-Robots-Tag"))
	}
	for _, path := range []string{"/", "/journal", "/admin", "/admin/analytics"} {
		page := request(api, "HEAD", path, "", nil)
		requireStatus(t, page, http.StatusOK)
		policy := page.Header().Get("Content-Security-Policy")
		wantAncestors := "frame-ancestors 'self' https://web.telegram.org"
		if strings.HasPrefix(path, "/admin") {
			wantAncestors = "frame-ancestors 'none'"
		}
		for _, directive := range []string{wantAncestors, "object-src 'none'", "script-src 'self' 'wasm-unsafe-eval' https://telegram.org",
			"img-src 'self' data: blob: https://tile.openstreetmap.org https://t.me https://telegram.org https://*.telegram.org https://*.telesco.pe https://*.telegram-cdn.org",
		} {
			if !strings.Contains(policy, directive) {
				t.Errorf("%s CSP = %q, missing %q", path, policy, directive)
			}
		}
		if got := page.Header().Get("Referrer-Policy"); got != "strict-origin" {
			t.Errorf("%s Referrer-Policy = %q", path, got)
		}
	}
	asset := request(api, "GET", "/app.js", "", nil)
	requireStatus(t, asset, http.StatusOK)
	if asset.Body.String() != "console.log('garage')" || asset.Header().Get("X-Robots-Tag") != "" {
		t.Fatalf("unexpected static asset: %s robots=%q", asset.Body.String(), asset.Header().Get("X-Robots-Tag"))
	}
	sw := request(api, "GET", "/sw.js", "", nil)
	requireStatus(t, sw, http.StatusOK)
	if sw.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("sw.js Cache-Control = %q", sw.Header().Get("Cache-Control"))
	}
	if got := sw.Header().Get("Content-Security-Policy"); !strings.Contains(got, "script-src 'self'") {
		t.Errorf("sw.js CSP = %q", got)
	}
	reg := request(api, "GET", "/registerSW.js", "", nil)
	requireStatus(t, reg, http.StatusOK)
	if reg.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("registerSW.js Cache-Control = %q", reg.Header().Get("Cache-Control"))
	}
	manifest := request(api, "GET", "/manifest.webmanifest", "", nil)
	requireStatus(t, manifest, http.StatusOK)
	if manifest.Header().Get("Content-Type") != "application/manifest+json; charset=utf-8" ||
		manifest.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("manifest headers: type=%q cache=%q", manifest.Header().Get("Content-Type"), manifest.Header().Get("Cache-Control"))
	}
	hashed := request(api, "GET", "/assets/main-abc.js", "", nil)
	requireStatus(t, hashed, http.StatusOK)
	if hashed.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("hashed asset Cache-Control = %q", hashed.Header().Get("Cache-Control"))
	}
	requireStatus(t, request(api, "GET", "/api/v1/unknown", "", nil), http.StatusUnauthorized)
	cookie := devLogin(t, api)
	w := request(api, "GET", "/api/v1/unknown", "", cookie)
	requireStatus(t, w, http.StatusNotFound)
	if got := w.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
		t.Fatalf("API fallback Content-Type = %q", got)
	}
}

func TestCarCoverDownscaleStripsMetadata(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	api := openGarage(t, dir, devConfig(), "").handler
	cookie := devLogin(t, api)
	photo := jpegWithGPS(t, 3000, 1000)
	saved := response[testCar](t, upload(t, api, cookie, photo), http.StatusOK)
	download := request(api, "GET", *saved.PhotoURL+"&download=1", "", cookie)
	requireStatus(t, download, http.StatusOK)
	if download.Header().Get("Content-Type") != "image/jpeg" || bytes.Contains(download.Body.Bytes(), []byte("Exif\x00\x00")) {
		t.Fatalf("sanitized cover headers = %v", download.Header())
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(download.Body.Bytes()))
	if err != nil || cfg.Width != 2048 || cfg.Height != 682 {
		t.Fatalf("downscaled cover = %+v, %v", cfg, err)
	}
}

func TestCarMediaQuota(t *testing.T) {
	t.Setenv("CHECKIN_MAX_CAR_MEDIA_FILES", "1")
	t.Setenv("CHECKIN_MAX_CAR_MEDIA_BYTES", "0")
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	upload(t, api, cookie, photo.Bytes())
	// Replacing the cover keeps one file and must not be rejected.
	requireStatus(t, upload(t, api, cookie, photo.Bytes()), http.StatusOK)

	expense := response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie), http.StatusCreated)
	body := multipartRequest(t, api, "/api/v1/cars/1/attachments", cookie, "file", "receipt.pdf", []byte("%PDF-1.4 quota"), map[string]string{"expenseId": fmt.Sprint(expense.ID)})
	requireErrorCode(t, body, http.StatusRequestEntityTooLarge, "media_quota_exceeded", "file")

	t.Setenv("CHECKIN_MAX_CAR_MEDIA_FILES", "0")
	t.Setenv("CHECKIN_MAX_CAR_MEDIA_BYTES", "10")
	requireErrorCode(t, upload(t, api, cookie, photo.Bytes()), http.StatusRequestEntityTooLarge, "media_quota_exceeded", "file")
}
