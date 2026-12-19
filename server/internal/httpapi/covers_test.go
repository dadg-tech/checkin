package httpapi_test

import (
	"bytes"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

type coverCar struct {
	domain.Car
	PhotoURL      *string `json:"photoUrl"`
	CoverURL      string  `json:"coverUrl"`
	CoverShareURL string  `json:"coverShareUrl"`
	AccessRole    string  `json:"accessRole"`
}

func TestBMWCoverAssets(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	covers := filepath.Join(dir, "covers")
	id := "5__5-series__g30-g31"
	file := filepath.Join(covers, "v1", id, "card.webp")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("RIFF-webp"), 0o644); err != nil {
		t.Fatal(err)
	}
	manifest := `{"version":"v1","bodies":[{"id":"5__5-series__g30-g31","series":"5","name":"5 Series","code":"G30/G31","card":"5__5-series__g30-g31/card.webp","share":"5__5-series__g30-g31/share.webp"}]}`
	if err := os.WriteFile(filepath.Join(covers, "v1", "manifest.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	dist := t.TempDir()
	if err := os.WriteFile(filepath.Join(dist, "index.html"), []byte("<html>garage</html>"), 0600); err != nil {
		t.Fatal(err)
	}
	base := openGarage(t, dir, auth.Config{DevBypass: true}, "")
	api := httpapi.New(base.db, auth.New(base.db, auth.Config{DevBypass: true}), httpapi.Config{
		DataDir: dir, WebDistDir: dist, BMWCoversDir: covers, AssetsBaseURL: "https://cdn.example/catalog",
	})
	home := request(api, "GET", "/", "", nil)
	requireStatus(t, home, http.StatusOK)
	if policy := home.Header().Get("Content-Security-Policy"); !strings.Contains(policy, "https://cdn.example;") {
		t.Fatalf("configured cover CDN missing from CSP: %s", policy)
	}

	got := request(api, "GET", "/assets/bmw-covers/v1/"+id+"/card.webp", "", nil)
	requireStatus(t, got, http.StatusOK)
	if got.Header().Get("Content-Type") != "image/webp" ||
		got.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" ||
		got.Body.String() != "RIFF-webp" {
		t.Fatalf("asset headers %v body %q", got.Header(), got.Body.String())
	}
	requireStatus(t, request(api, "GET", "/assets/bmw-covers/v1/bad..id/card.webp", "", nil), http.StatusNotFound)
	requireStatus(t, request(api, "GET", "/assets/bmw-covers/v1/"+id+"/other.webp", "", nil), http.StatusNotFound)

	cookie := loginAs(t, api, 8801)
	body := request(api, "GET", "/api/v1/bmw-covers", "", cookie)
	requireStatus(t, body, http.StatusOK)
	if !strings.Contains(body.Body.String(), `"id":"5__5-series__g30-g31"`) || strings.Count(body.Body.String(), `"id"`) != 1 {
		t.Fatalf("disk manifest was not used: %s", body.Body.String())
	}
	fallback := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, fallback)
	listed := request(fallback, "GET", "/assets/bmw-covers/v1/manifest.json", "", nil)
	requireStatus(t, listed, http.StatusOK)
	if strings.Count(listed.Body.String(), `"id"`) != 21 || !strings.Contains(listed.Body.String(), `"version":"v1"`) {
		t.Fatalf("fallback manifest = %s", listed.Body.String())
	}
	car := response[coverCar](t, request(fallback, "GET", "/api/v1/cars/1", "", owner), http.StatusOK)
	if car.CoverSource != "default" || car.CoverURL != "/assets/bmw-covers/v1/_default__neutral-studio/card.webp" {
		t.Fatalf("default cover = %+v", car)
	}
}

func TestCoverMatchingCustomRestoreAndOwnerOnly(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	base := openGarage(t, dir, auth.Config{DevBypass: true}, "")
	invites, err := store.NewInvitations(base.db, 8802, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	api := httpapi.New(base.db, auth.New(base.db, auth.Config{DevBypass: true, Invitations: invites}), httpapi.Config{
		DataDir: dir, AssetsBaseURL: "https://cdn.example", Invitations: invites,
	})
	owner := loginAs(t, api, 8802)
	cars := listCars(t, api, owner)
	path := carPath(cars[0].ID)
	read := func() coverCar {
		t.Helper()
		return response[coverCar](t, request(api, "GET", path, "", owner), http.StatusOK)
	}
	if car := read(); car.CoverSource != "default" || !strings.HasPrefix(car.CoverURL, "https://cdn.example/assets/bmw-covers/v1/") {
		t.Fatalf("base url cover = %+v", car)
	}
	matched := response[coverCar](t, request(api, "PATCH", path, `{"name":"BMW X5","spec":"2020"}`, owner), http.StatusOK)
	if matched.CoverSource != "catalog" || matched.CoverCatalogID != "x__x5__g05" || matched.BodyCode != "G05" ||
		matched.CoverShareURL != "https://cdn.example/assets/bmw-covers/v1/x__x5__g05/share.webp" {
		t.Fatalf("model year = %+v", matched)
	}
	requireStatus(t, request(api, "PUT", path+"/passport", `{"vin":"WBA3A9C070VA00000","items":[]}`, owner), http.StatusOK)
	if car := read(); car.CoverCatalogID != "3__3-series__f30-f31" || car.CoverSource != "catalog" {
		t.Fatalf("vin cover = %+v", car)
	}
	pinned := response[coverCar](t, request(api, "PATCH", path, `{"coverCatalogId":"m__m3__f80"}`, owner), http.StatusOK)
	if pinned.CoverCatalogID != "m__m3__f80" || pinned.BodyCode != "F80" || pinned.CoverSource != "catalog" {
		t.Fatalf("manual cover = %+v", pinned)
	}
	again := response[coverCar](t, request(api, "PATCH", path, `{"coverCatalogId":"m__m3__f80"}`, owner), http.StatusOK)
	if again.CoverCatalogID != pinned.CoverCatalogID || again.CoverURL != pinned.CoverURL {
		t.Fatalf("repeat = %+v", again)
	}
	kept := response[coverCar](t, request(api, "PATCH", path, `{"spec":"X5 2020"}`, owner), http.StatusOK)
	if kept.CoverCatalogID != "m__m3__f80" {
		t.Fatalf("pinned cover changed to %+v", kept)
	}

	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	custom := response[coverCar](t, uploadPhoto(t, api, owner, path, photo.Bytes()), http.StatusOK)
	if custom.CoverSource != "custom" || custom.PhotoURL == nil || custom.CoverURL != *custom.PhotoURL || custom.CoverShareURL != *custom.PhotoURL {
		t.Fatalf("custom cover = %+v", custom)
	}
	restored := response[coverCar](t, request(api, "DELETE", path+"/photo", "", owner), http.StatusOK)
	if restored.PhotoURL != nil || restored.CoverSource != "catalog" || restored.CoverCatalogID != "m__m3__f80" {
		t.Fatalf("restore = %+v", restored)
	}
	repeated := response[coverCar](t, request(api, "DELETE", path+"/photo", "", owner), http.StatusOK)
	if repeated.CoverSource != "catalog" || repeated.CoverCatalogID != restored.CoverCatalogID || repeated.PhotoURL != nil {
		t.Fatalf("repeat restore = %+v", repeated)
	}
	cleared := response[coverCar](t, request(api, "PATCH", path, `{"coverCatalogId":""}`, owner), http.StatusOK)
	if cleared.CoverSource != "catalog" || cleared.CoverCatalogID != "3__3-series__f30-f31" || cleared.CoverPinned {
		t.Fatalf("unpin = %+v", cleared)
	}
	requireErrorCode(t, request(api, "PATCH", path, `{"coverCatalogId":"missing"}`, owner), http.StatusBadRequest, "validation_error", "coverCatalogId")

	member := loginAs(t, api, 8803)
	issued := issueFamily(t, api, owner, cars[0].ID, "cover-slot")
	code := issued.URL[strings.LastIndex(issued.URL, "fam_")+4:]
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", `{"code":"`+code+`"}`, member), http.StatusNoContent)
	requireErrorCode(t, request(api, "PATCH", path, `{"coverCatalogId":"m__m3__f80"}`, member), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, uploadPhoto(t, api, member, path, photo.Bytes()), http.StatusForbidden, "forbidden", "")
	if seen := response[coverCar](t, request(api, "GET", path, "", member), http.StatusOK); seen.CoverCatalogID != "3__3-series__f30-f31" || seen.AccessRole != "editor" {
		t.Fatalf("editor view = %+v", seen)
	}
	if _, err := base.db.DB.Exec(`DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 8802)`); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "PATCH", path, `{"spec":"X5 2021"}`, owner), http.StatusForbidden, "READ_ONLY", "")
}

func uploadPhoto(t *testing.T, api http.Handler, cookie *http.Cookie, path string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, err := form.CreateFormFile("file", "car.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(data); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	return request(api, "POST", path+"/photo", body.String(), cookie, "Content-Type", form.FormDataContentType())
}
