package httpapi_test

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const privateJPEGMarker = "EXIF-SECRET-GPS-12345"

// jpegWithMetadata returns a valid JPEG with a COM segment carrying marker.
// Re-encoding the pixels for display drops the segment.
func jpegWithMetadata(t *testing.T, marker string) []byte {
	t.Helper()
	pixels := image.NewGray(image.Rect(0, 0, 32, 24))
	for i := range pixels.Pix {
		pixels.Pix[i] = byte(i*7 ^ i>>3)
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

type stoLinkResponse struct {
	Path      string `json:"path"`
	ExpiresAt string `json:"expiresAt"`
}

func TestStoLinkAccessAndPublicProjection(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	f := openGarage(t, dir, devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 100)
	member := loginAs(t, api, 101)
	stranger := loginAs(t, api, 102)
	carID := listCars(t, api, owner)[0].ID
	grantCarEditor(t, f, carID, 100, 101)
	car := carPath(carID)
	link := car + "/sto-link"
	for _, op := range []struct{ method, path string }{
		{"GET", link}, {"POST", link}, {"DELETE", link},
	} {
		requireStatus(t, request(api, op.method, op.path, "", nil), 401)
		requireStatus(t, request(api, op.method, op.path, "", member), 403)
		requireStatus(t, request(api, op.method, op.path, "", stranger), 404)
	}
	state := response[map[string]any](t, request(api, "GET", link, "", owner), 200)
	assertExactKeys(t, state, "active")
	if state["active"] != false {
		t.Fatalf("new car has active link: %v", state)
	}

	ownerID := memberID(t, f.db, 100)
	uploadDir := filepath.Join(dir, "uploads", fmt.Sprintf("users/%d/cars/%d/symptoms", ownerID, carID))
	if err := os.MkdirAll(uploadDir, 0700); err != nil {
		t.Fatal(err)
	}
	picture := jpegWithMetadata(t, privateJPEGMarker)
	if err := os.WriteFile(filepath.Join(uploadDir, "selected.jpg"), picture, 0600); err != nil {
		t.Fatal(err)
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`UPDATE cars SET name='BMW А123ВС77', spec='G20', vin='WBA12345678901234', plate='А123ВС77', odometer_km=42000 WHERE id=?`, []any{carID}},
		{`INSERT INTO symptoms (id, car_id, recorded_date, odometer_km, note, file_path, content_type) VALUES
			(1, ?1, '2026-12-01', 41000, 'Стук А123ВС77 за 8 000 ₽', ?2, 'image/jpeg'),
			(3, ?1, '2026-12-01', 41000, 'Свист', 'sound.mp3', 'audio/mpeg'),
			(4, ?1, '2026-12-01', 41000, 'Дрожит руль', 'wheel.mp4', 'video/mp4'),
			(2, ?1, '2026-12-02', 42000, 'Лишний симптом', NULL, NULL)`, []any{carID, fmt.Sprintf("users/%d/cars/%d/symptoms/selected.jpg", ownerID, carID)}},
		{`INSERT INTO service_logs (id, car_id, kind, title, done_date, odometer_km, amount_kopecks, comment, created_at, updated_at) VALUES
			(10, ?1, 'repair', 'Замена опоры', '2026-11-01', 40000, 991234, 'секретный комментарий', '2026-11-01', '2026-11-01'),
			(11, ?1, 'service', 'Лишняя работа', '2026-10-01', 39000, 555555, 'секрет', '2026-10-01', '2026-10-01')`, []any{carID}},
		{`INSERT INTO installed_parts (car_id, id, service_log_id, zone, name, name_key, sku, amount_kopecks, purchase_url, manufacturer) VALUES
			(?1, '11111111-1111-4111-8111-111111111111', 10, 'engine', 'Опора', 'опора', 'SKU-10', 123456, 'https://private.example/part', 'Бренд')`, []any{carID}},
		{`INSERT INTO retrofit_projects (id, car_id, title, status, budget_kopecks, notes, items) VALUES
			(20, ?1, 'Подвеска', 'completed', 777777, 'личная заметка', '[{"kind":"part","title":"Амортизатор","sku":"AM-1","plannedKopecks":456789,"done":true}]')`, []any{carID}},
		{`INSERT INTO part_candidates (car_id, id, zone, name, name_key, side, axle, manufacturer, sku, purchase_url, saved_at) VALUES
			(?1, '22222222-2222-4222-8222-222222222222', 'brakes', 'Колодки', 'колодки', 'left', 'front', 'ATE', 'P-1', 'https://shop.example/private', '2026-12-01')`, []any{carID}},
	} {
		if _, err := f.db.DB.ExecContext(t.Context(), stmt.sql, stmt.args...); err != nil {
			t.Fatal(err)
		}
	}

	body := `{"symptomIds":[1,3,4],"repairIds":[10],"retrofitIds":[20],"partIds":["22222222-2222-4222-8222-222222222222"],"expiresInDays":7}`
	requireStatus(t, request(api, "POST", link, `{"symptomIds":[],"repairIds":[],"retrofitIds":[],"partIds":[],"expiresInDays":7}`, owner), 400)
	created := response[stoLinkResponse](t, request(api, "POST", link, body, owner), 200)
	if !strings.HasPrefix(created.Path, "/sto/#") || len(created.Path) != 49 || created.ExpiresAt == "" {
		t.Fatalf("unexpected link: %+v", created)
	}
	token := strings.TrimPrefix(created.Path, "/sto/#")
	state = response[map[string]any](t, request(api, "GET", link, "", owner), 200)
	assertExactKeys(t, state, "active", "expiresAt")
	if state["active"] != true || state["expiresAt"] != created.ExpiresAt {
		t.Fatalf("active state: %v", state)
	}

	entry := request(api, "GET", "/sto/", "", owner)
	requireStatus(t, entry, 200)
	entryBody := entry.Body.String()
	if strings.Contains(entryBody, "BMW") || strings.Contains(entryBody, token) ||
		!strings.Contains(entryBody, "/api/v1/sto-share") || len(entry.Result().Cookies()) != 0 ||
		entry.Header().Get("Referrer-Policy") != "no-referrer" ||
		!strings.Contains(entry.Header().Get("Cache-Control"), "no-store") ||
		!strings.Contains(entry.Header().Get("Content-Security-Policy"), "media-src 'self'") {
		t.Fatalf("bad entry response: %s", entryBody)
	}

	public := func(method string) *http.Response {
		w := request(api, method, "/api/v1/sto-share", "", nil, "X-Sto-Token", token)
		return w.Result()
	}
	page := public("GET")
	if page.StatusCode != 200 || !strings.Contains(page.Header.Get("Cache-Control"), "no-store") ||
		!strings.Contains(page.Header.Get("X-Robots-Tag"), "noindex") ||
		page.Header.Get("Referrer-Policy") != "no-referrer" ||
		!strings.Contains(page.Header.Get("Content-Security-Policy"), "media-src 'self'") {
		t.Fatalf("public page headers: %d %v", page.StatusCode, page.Header)
	}
	englishEntry := request(api, "GET", "/sto/", "", nil, "Accept-Language", "en")
	requireStatus(t, englishEntry, http.StatusOK)
	for _, label := range []string{`lang="en"`, "Opening the workshop brief", "Try again", "follow the original link"} {
		if !strings.Contains(englishEntry.Body.String(), label) {
			t.Errorf("missing English workshop entry label %q", label)
		}
	}
	english := request(api, "GET", "/api/v1/sto-share", "", nil, "X-Sto-Token", token, "Accept-Language", "en")
	requireStatus(t, english, http.StatusOK)
	for _, media := range []string{"Audio", "Video"} {
		if !strings.Contains(english.Body.String(), media+" · Open the original workshop link to play this recording.") {
			t.Errorf("missing print instructions for %s", media)
		}
	}
	for _, label := range []string{`lang="en"`, "Print / PDF", "Symptoms", "Modifications and retrofits", "Related past repairs", "Purchased parts", "link expires", "Стук … за …", "Замена опоры"} {
		if !strings.Contains(english.Body.String(), label) {
			t.Errorf("missing English workshop brief label %q", label)
		}
	}
	if strings.Contains(english.Body.String(), token) || strings.Contains(english.Body.String(), "секретный комментарий") {
		t.Fatal("English workshop brief exposed confidential data")
	}
	var pageBody strings.Builder
	buf := new(bytes.Buffer)
	if _, err := buf.ReadFrom(page.Body); err != nil {
		t.Fatal(err)
	}
	page.Body.Close()
	pageBody.WriteString(buf.String())
	bodyHTML := pageBody.String()
	if strings.Count(bodyHTML, "Для воспроизведения откройте исходную ссылку для СТО.") != 2 {
		t.Error("only the audio and video need playback instructions in print")
	}
	for _, want := range []string{
		"BMW …", "WBA••••••••••1234", "Стук … за …", "Симптомы", "Модификации и дооснащение",
		"Связанные прошлые ремонты", "Купленные детали", "Замена опоры", "Опора",
		"SKU-10", "Подвеска", "Амортизатор", "AM-1", "Колодки", "ATE", "P-1",
		`src="/api/v1/sto-share/media/1"`, "ссылка действует до",
	} {
		if !strings.Contains(bodyHTML, want) {
			t.Errorf("missing %q in public page", want)
		}
	}
	for _, private := range []string{
		"Лишний симптом", "Лишняя работа", "секретный комментарий", "секрет", "личная заметка",
		"991234", "555555", "123456", "777777", "456789", "private.example", "shop.example",
		"WBA12345678901234", "А123ВС77", token, "/api/v1/cars",
	} {
		if strings.Contains(bodyHTML, private) {
			t.Errorf("unexpected private %q in public page", private)
		}
	}
	cookies := page.Cookies()
	if len(cookies) != 1 {
		t.Fatalf("expected one media cookie, got %v", cookies)
	}
	mediaCookie := cookies[0]
	if mediaCookie.Name != "checkin_sto_link" || mediaCookie.Value != token || !mediaCookie.HttpOnly ||
		mediaCookie.Secure || mediaCookie.SameSite != http.SameSiteStrictMode ||
		mediaCookie.Path != "/api/v1/sto-share/media" || mediaCookie.MaxAge <= 0 {
		t.Fatalf("bad media cookie: %+v", mediaCookie)
	}
	// HTTPS requests mark the media cookie Secure.
	securePage := request(api, "GET", "/api/v1/sto-share", "", nil, "X-Sto-Token", token, "X-Forwarded-Proto", "https")
	requireStatus(t, securePage, 200)
	if c := securePage.Result().Cookies(); len(c) != 1 || !c[0].Secure {
		t.Fatalf("HTTPS media cookie: %v", c)
	}

	head := request(api, "HEAD", "/api/v1/sto-share", "", nil, "X-Sto-Token", token)
	requireStatus(t, head, 200)
	if head.Body.Len() != 0 {
		t.Fatal("HEAD returned a body")
	}
	requireStatus(t, request(api, "POST", "/api/v1/sto-share", "", nil, "X-Sto-Token", token), 405)
	requireStatus(t, request(api, "GET", "/api/v1/sto-share?token="+token, "", nil), 404)
	requireStatus(t, request(api, "GET", "/api/v1/sto-share", "", nil, "Authorization", "Bearer "+token), 404)

	mediaReq := func(id int64, cookie *http.Cookie) *http.Response {
		return request(api, "GET", fmt.Sprintf("/api/v1/sto-share/media/%d", id), "", cookie).Result()
	}
	noCookie := mediaReq(1, nil)
	noCookie.Body.Close()
	if noCookie.StatusCode != 404 {
		t.Fatalf("media without cookie = %d", noCookie.StatusCode)
	}
	media := mediaReq(1, mediaCookie)
	if media.StatusCode != 200 || media.Header.Get("Content-Type") != "image/jpeg" ||
		media.Header.Get("Cache-Control") != "private, no-store" ||
		media.Header.Get("Content-Disposition") != "inline" {
		t.Fatalf("selected media: %d %v", media.StatusCode, media.Header)
	}
	mediaBody := new(bytes.Buffer)
	if _, err := mediaBody.ReadFrom(media.Body); err != nil {
		t.Fatal(err)
	}
	media.Body.Close()
	if bytes.Contains(mediaBody.Bytes(), []byte(privateJPEGMarker)) || bytes.Equal(mediaBody.Bytes(), picture) {
		t.Fatal("workshop media leaked original metadata")
	}
	if _, _, err := image.DecodeConfig(bytes.NewReader(mediaBody.Bytes())); err != nil {
		t.Fatalf("workshop media is not a valid image: %v", err)
	}
	// Corrupt image bytes must fail closed instead of serving raw bytes.
	corrupted := append(append([]byte(nil), picture[:len(picture)/3]...), []byte(privateJPEGMarker)...)
	if err := os.WriteFile(filepath.Join(uploadDir, "selected.jpg"), corrupted, 0600); err != nil {
		t.Fatal(err)
	}
	broken := request(api, "GET", "/api/v1/sto-share/media/1", "", mediaCookie)
	requireErrorCode(t, broken, http.StatusUnprocessableEntity, "preview_unavailable", "")
	if bytes.Contains(broken.Body.Bytes(), []byte(privateJPEGMarker)) {
		t.Fatal("failed preview response leaked raw image bytes")
	}
	other := mediaReq(2, mediaCookie)
	other.Body.Close()
	if other.StatusCode != 404 {
		t.Fatalf("unselected media = %d", other.StatusCode)
	}

	requireStatus(t, request(api, "DELETE", link, "", owner), 204)
	requireStatus(t, request(api, "DELETE", link, "", owner), 204)
	gone := public("GET")
	gone.Body.Close()
	if gone.StatusCode != 404 {
		t.Fatalf("revoked public page = %d", gone.StatusCode)
	}
	revokedMedia := mediaReq(1, mediaCookie)
	revokedMedia.Body.Close()
	if revokedMedia.StatusCode != 404 {
		t.Fatalf("revoked media = %d", revokedMedia.StatusCode)
	}

	// Expired links are unavailable without requiring a cleanup job.
	created = response[stoLinkResponse](t, request(api, "POST", link, body, owner), 200)
	token = strings.TrimPrefix(created.Path, "/sto/#")
	now := time.Now().Unix()
	if _, err := f.db.DB.ExecContext(t.Context(),
		"UPDATE sto_shares SET created_at = ?, expires_at = ? WHERE car_id = ?", now-100, now-1, carID); err != nil {
		t.Fatal(err)
	}
	expired := request(api, "GET", "/api/v1/sto-share", "", nil, "X-Sto-Token", token).Result()
	expired.Body.Close()
	if expired.StatusCode != 404 {
		t.Fatalf("expired public page = %d", expired.StatusCode)
	}
	expiredMedia := mediaReq(1, &http.Cookie{Name: "checkin_sto_link", Value: token})
	expiredMedia.Body.Close()
	if expiredMedia.StatusCode != 404 {
		t.Fatalf("expired media = %d", expiredMedia.StatusCode)
	}

	// A read-only owner can still revoke an existing shop link.
	created = response[stoLinkResponse](t, request(api, "POST", link, body, owner), 200)
	requireStatus(t, request(api, "POST", link, body, owner), 200)
	if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = ?", ownerID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "POST", link, body, owner), 403)
	requireStatus(t, request(api, "DELETE", link, "", owner), 204)
	_ = created
}
