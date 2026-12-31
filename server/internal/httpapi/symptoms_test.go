package httpapi_test

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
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
		bytes.Contains(download.Body.Bytes(), []byte(privateJPEGMarker)) {
		t.Fatalf("bad photo download: %v %v", download.Header(), err)
	}
	if _, _, err := image.DecodeConfig(bytes.NewReader(download.Body.Bytes())); err != nil {
		t.Fatalf("download is not a valid image: %v", err)
	}
	report := request(api, "GET", path+"/symptom-report", "", cookie)
	requireStatus(t, report, 200)
	englishReport := request(api, "GET", path+"/symptom-report?lang=en", "", cookie, "Accept-Language", "ru")
	requireStatus(t, englishReport, http.StatusOK)
	for _, label := range []string{`lang="en"`, "Symptom diary for the workshop", "mileage not recorded", "Пятно на коврике", "img-src data:"} {
		if !strings.Contains(englishReport.Body.String(), label) {
			t.Errorf("missing English symptom report label %q", label)
		}
	}
	if englishReport.Header().Get("Content-Language") != "en" || englishReport.Header().Get("Content-Disposition") != report.Header().Get("Content-Disposition") {
		t.Fatal("localization changed the download contract")
	}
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
func addSymptomFamilyEditor(t *testing.T, db *store.Store, ownerTelegram, memberTelegram int64, carID domain.CarID) {
	t.Helper()
	owner, err := db.UserByTelegram(t.Context(), ownerTelegram)
	if err != nil {
		t.Fatal(err)
	}
	member, err := db.UserByTelegram(t.Context(), memberTelegram)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.Exec(
		"INSERT INTO car_members(owner_user_id, car_id, member_user_id, created_at) VALUES (?, ?, ?, ?)",
		owner.ID, int64(carID), member.ID, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
}

func queryStrings(db *sql.DB, query string, args ...any) ([]string, error) {
	rows, err := db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var item string
		if err := rows.Scan(&item); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func readStoreFile(store uploads.Store, key string) ([]byte, error) {
	file, err := store.Open(key)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return io.ReadAll(file)
}

func symptomAttachmentSamples(t *testing.T) []struct {
	name        string
	data        []byte
	mediaKind   string
	contentType string
	ext         string
} {
	t.Helper()
	ebml := []byte{0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01}
	webmAudio := append(append([]byte{}, ebml...), []byte("webmA_OPUS")...)
	webmVideo := append(append([]byte{}, ebml...), []byte("webmV_VP9")...)
	webmAV := append(append([]byte{}, ebml...), []byte("webmV_VP9A_OPUS")...)
	mp4 := func(brand string) []byte {
		return []byte{0, 0, 0, 24, 'f', 't', 'y', 'p', brand[0], brand[1], brand[2], brand[3], 0, 0, 0, 0}
	}
	return []struct {
		name        string
		data        []byte
		mediaKind   string
		contentType string
		ext         string
	}{
		{"voice.mp3", []byte("ID3\x03\x00\x00\x00\x00\x00\x00voice"), "audio", "audio/mpeg", ".mp3"},
		{"voice.m4a", mp4("M4A "), "audio", "audio/mp4", ".m4a"},
		{"voice.ogg", []byte("OggS\x00\x02voice"), "audio", "audio/ogg", ".ogg"},
		{"voice.webm", webmAudio, "audio", "audio/webm", ".webm"},
		{"voice.wav", []byte("RIFF$\x00\x00\x00WAVEfmt "), "audio", "audio/wav", ".wav"},
		{"clip.mp4", mp4("isom"), "video", "video/mp4", ".mp4"},
		{"clip.webm", webmVideo, "video", "video/webm", ".webm"},
		{"clip-av.webm", webmAV, "video", "video/webm", ".webm"},
		{"clip.mov", mp4("qt  "), "video", "video/quicktime", ".mov"},
		{"photo.jpg", jpegWithMetadata(t, privateJPEGMarker), "photo", "image/jpeg", ".jpg"},
	}
}

func countSymptomUploadFiles(t *testing.T, dir string) []string {
	t.Helper()
	var files []string
	root := filepath.Join(dir, "uploads", "users")
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.Type().IsRegular() && filepath.Base(filepath.Dir(path)) == "symptoms" {
			files = append(files, path)
		}
		return nil
	})
	return files
}

type testSymptomAttachment struct {
	domain.SymptomAttachment
	FileURL string `json:"fileUrl"`
}

func TestSymptomAttachmentsMediaEncryptionAndCleanup(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	ring, err := uploads.ParseKeyRing("k1:" + base64.RawStdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	if err != nil {
		t.Fatal(err)
	}
	garage := openGarageWithConfig(t, devConfig(), httpapi.Config{
		DataDir: dir,
		Files:   uploads.WrapEncrypted(uploads.NewLocal(filepath.Join(dir, "uploads")), ring),
	})
	api := garage.handler
	owner, other, memberCookie := loginAs(t, api, 101), loginAs(t, api, 202), loginAs(t, api, 303)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	otherCar := carPath(listCars(t, api, other)[0].ID)

	created := response[testSymptom](t, multipartCompleteRequest(t, api, car+"/symptoms", owner,
		[]struct{ k, v string }{
			{"note", "Вибрация на холодную"}, {"ambientTempC", "-12"},
			{"drivingConditions", "cold_start"}, {"drivingConditions", "bumps"},
		}, nil, "Idempotency-Key", "symptom-context"), 201)
	if created.AmbientTempC == nil || *created.AmbientTempC != -12 || len(created.DrivingConditions) != 2 ||
		created.DrivingConditions[0] != domain.DrivingColdStart || created.DrivingConditions[1] != domain.DrivingBumps {
		t.Fatalf("created symptom context = %+v", created)
	}
	retry := response[testSymptom](t, multipartCompleteRequest(t, api, car+"/symptoms", owner,
		[]struct{ k, v string }{
			{"note", "Вибрация на холодную"}, {"ambientTempC", "-12"},
			{"drivingConditions", "cold_start"}, {"drivingConditions", "bumps"},
		}, nil, "Idempotency-Key", "symptom-context"), 200)
	if retry.ID != created.ID {
		t.Fatalf("idempotent retry = %+v", retry)
	}
	requireStatus(t, multipartCompleteRequest(t, api, car+"/symptoms", owner,
		[]struct{ k, v string }{
			{"note", "Вибрация на холодную"}, {"ambientTempC", "-11"},
			{"drivingConditions", "cold_start"}, {"drivingConditions", "bumps"},
		}, nil, "Idempotency-Key", "symptom-context"), 409)
	symptomPath := fmt.Sprintf("%s/symptoms/%d", car, created.ID)
	patched := response[testSymptom](t, request(api, "PATCH", symptomPath,
		`{"ambientTempC":null,"drivingConditions":["highway"],"odometerKm":12345}`, owner), 200)
	if patched.AmbientTempC != nil || len(patched.DrivingConditions) != 1 || patched.DrivingConditions[0] != domain.DrivingHighway ||
		patched.OdometerKm == nil || *patched.OdometerKm != 12345 {
		t.Fatalf("patched symptom = %+v", patched)
	}
	requireErrorCode(t, request(api, "PATCH", symptomPath, `{"drivingConditions":["drift"]}`, owner), 400, "validation_error", "drivingConditions")
	requireErrorCode(t, request(api, "PATCH", symptomPath, `{"ambientTempC":101}`, owner), 400, "validation_error", "ambientTempC")

	attachmentsPath := symptomPath + "/attachments"
	upload := func(path string, cookie *http.Cookie, name string, data []byte, fields ...struct{ k, v string }) *httptest.ResponseRecorder {
		return multipartCompleteRequest(t, api, path, cookie, fields, []multipartFile{{field: "file", name: name, content: data}})
	}
	samples := symptomAttachmentSamples(t)
	createdAttachments := make([]testSymptomAttachment, 0, len(samples))
	for _, sample := range samples {
		item := response[testSymptomAttachment](t,
			upload(attachmentsPath, owner, sample.name, sample.data, struct{ k, v string }{"durationSec", "1.5"}), 201)
		if item.MediaKind != sample.mediaKind || item.ContentType != sample.contentType ||
			item.DurationSec == nil || *item.DurationSec != 1.5 || item.SizeBytes != int64(len(sample.data)) ||
			!strings.HasSuffix(item.FileURL, fmt.Sprintf("/symptoms/%d/attachments/%d/file", created.ID, item.ID)) {
			t.Fatalf("attachment %s = %+v", sample.name, item)
		}
		createdAttachments = append(createdAttachments, item)
	}
	requireErrorCode(t, upload(attachmentsPath, owner, "note.html", []byte("<html><script>alert(1)</script>")), 415, "invalid_attachment", "file")
	requireErrorCode(t, upload(attachmentsPath, owner, "fake.mp3", []byte("not an mp3 file"), struct{ k, v string }{"durationSec", "1"}), 415, "invalid_attachment", "file")
	webmWithoutDocType := []byte{0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 'A', '_', 'O', 'P', 'U', 'S'}
	requireErrorCode(t, upload(attachmentsPath, owner, "spoof.webm", webmWithoutDocType), 415, "invalid_attachment", "file")
	requireErrorCode(t, upload(attachmentsPath, owner, "spoof.mp4", []byte{0, 0, 0, 24, 'f', 't', 'y', 'p', 'a', 'v', 'i', 'f', 0, 0, 0, 0}), 415, "invalid_attachment", "file")
	requireErrorCode(t, upload(attachmentsPath, owner, "voice.mp3", []byte("ID3\x03\x00\x00\x00voice"), struct{ k, v string }{"durationSec", "-1"}), 400, "validation_error", "durationSec")
	requireErrorCode(t, upload(attachmentsPath, owner, "big.mp4", make([]byte, domain.MaxAttachmentBytes+1)), 413, "attachment_too_large", "file")

	// Every stored file is encrypted envelope ciphertext, not plaintext media.
	uploadFiles := countSymptomUploadFiles(t, dir)
	if len(uploadFiles) != len(samples) {
		t.Fatalf("stored symptom files = %d, want %d", len(uploadFiles), len(samples))
	}
	paths, err := queryStrings(garage.db.DB, "SELECT file_path FROM symptom_attachments WHERE car_id = ? ORDER BY id", int64(carID))
	if err != nil || len(paths) != len(samples) {
		t.Fatalf("stored attachment paths = %v, err = %v", paths, err)
	}
	local := uploads.NewLocal(filepath.Join(dir, "uploads"))
	for _, storedPath := range paths {
		encrypted, keyID, err := uploads.Inspect(local, storedPath)
		if err != nil || !encrypted || keyID != "k1" {
			t.Fatalf("attachment %s encryption = %t %q %v", storedPath, encrypted, keyID, err)
		}
		raw, err := readStoreFile(local, storedPath)
		if err != nil {
			t.Fatal(err)
		}
		for _, sample := range samples {
			if bytes.Contains(raw, sample.data) {
				t.Fatalf("attachment %s stored plaintext %s", storedPath, sample.name)
			}
		}
	}

	// Cross-car and unauthenticated access.
	requireStatus(t, request(api, "GET", createdAttachments[0].FileURL, "", nil), 401)
	requireStatus(t, request(api, "GET", createdAttachments[0].FileURL, "", other), 404)
	requireStatus(t, request(api, "GET", attachmentsPath, "", other), 404)
	requireStatus(t, upload(attachmentsPath, other, "voice.ogg", []byte("OggS\x00voice")), 404)
	if after := countSymptomUploadFiles(t, dir); len(after) != len(samples) {
		t.Fatalf("failed cross-car upload leaked files: %d", len(after))
	}
	requireStatus(t, upload(otherCar+fmt.Sprintf("/symptoms/%d/attachments", created.ID), other, "voice.ogg", []byte("OggS\x00voice")), 404)

	list := response[itemsResponse[testSymptomAttachment]](t, request(api, "GET", attachmentsPath, "", owner), 200)
	if len(list.Items) != len(samples) {
		t.Fatalf("attachment list = %+v", list)
	}
	download := request(api, "GET", createdAttachments[0].FileURL+"?download=1", "", owner)
	requireStatus(t, download, 200)
	_, params, err := mime.ParseMediaType(download.Header().Get("Content-Disposition"))
	if err != nil || params["filename"] != "attachment.mp3" || download.Header().Get("Content-Type") != "audio/mpeg" ||
		download.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("attachment download headers = %v, err = %v", download.Header(), err)
	}
	rangeResp := request(api, "GET", createdAttachments[0].FileURL, "", owner, "Range", "bytes=0-3")
	requireStatus(t, rangeResp, 206)
	if !bytes.Equal(rangeResp.Body.Bytes(), []byte("ID3\x03")) {
		t.Fatalf("range body = %q", rangeResp.Body.Bytes())
	}

	// Family editors can read media but cannot mutate symptom attachments.
	addSymptomFamilyEditor(t, garage.db, 101, 303, carID)
	requireStatus(t, request(api, "GET", attachmentsPath, "", memberCookie), 200)
	requireStatus(t, request(api, "GET", createdAttachments[0].FileURL, "", memberCookie), 200)
	requireStatus(t, upload(attachmentsPath, memberCookie, "voice.ogg", []byte("OggS\x00voice")), 403)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", attachmentsPath, createdAttachments[0].ID), "", memberCookie), 403)

	// Deleting one attachment removes only its encrypted file.
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", attachmentsPath, createdAttachments[0].ID), "", owner), 204)
	requireStatus(t, request(api, "GET", createdAttachments[0].FileURL, "", owner), 404)
	if after := countSymptomUploadFiles(t, dir); len(after) != len(samples)-1 {
		t.Fatalf("files after one delete = %d, want %d", len(after), len(samples)-1)
	}
	// Deleting the symptom removes every remaining attachment file.
	requireStatus(t, request(api, "DELETE", symptomPath, "", owner), 204)
	if after := countSymptomUploadFiles(t, dir); len(after) != 0 {
		t.Fatalf("files after symptom delete = %d", len(after))
	}
	requireStatus(t, request(api, "GET", attachmentsPath, "", owner), 404)
}

func TestSymptomMechanicBriefRedactsPrivateData(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner, other, memberCookie := loginAs(t, api, 401), loginAs(t, api, 402), loginAs(t, api, 403)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	const vin, plate = "WBA12345678901234", "А123ВС77"
	if _, err := garage.db.DB.Exec(
		"UPDATE cars SET vin = ?, plate = ?, name = ?, spec = ? WHERE id = ?",
		vin, plate, "BMW "+vin, plate+" Touring", int64(carID)); err != nil {
		t.Fatal(err)
	}
	symptom := response[testSymptom](t, multipartCompleteRequest(t, api, car+"/symptoms", owner,
		[]struct{ k, v string }{
			{"note", "VIN " + vin + ", номер " + plate + ", заплатил 9 000 ₽. Публичное описание симптома"},
			{"ambientTempC", "-7"},
			{"drivingConditions", "cold_start"}, {"drivingConditions", "idle"},
		}, nil, "Idempotency-Key", "brief-symptom"), 201)
	attachment := response[testSymptomAttachment](t, multipartCompleteRequest(t, api,
		fmt.Sprintf("%s/symptoms/%d/attachments", car, symptom.ID), owner,
		[]struct{ k, v string }{{"durationSec", "2"}},
		[]multipartFile{{field: "file", name: "voice.ogg", content: []byte("OggS\x00brief")}}), 201)
	legacy := response[testSymptom](t, multipartCompleteRequest(t, api, car+"/symptoms", owner,
		[]struct{ k, v string }{{"note", "Старое голосовое сообщение"}, {"date", "2026-12-02"}},
		[]multipartFile{{field: "file", name: "legacy.ogg", content: []byte("OggS\x00legacy")}},
		"Idempotency-Key", "brief-legacy-recording"), 201)
	requireStatus(t, request(api, "POST", car+"/expenses",
		`{"category":"wash","amountKopecks":987654,"date":"2026-12-01","comment":"PRIVATE-COMMENT VIN `+vin+` `+plate+` 9 000 ₽"}`,
		owner), 201)

	brief := request(api, "GET", car+"/symptoms/mechanic-brief", "", owner)
	requireStatus(t, brief, 200)
	body := brief.Body.String()
	for _, forbidden := range []string{vin, plate, "9 000 ₽", "BMW " + vin, "PLATE-SECRET", "PRIVATE-COMMENT", `"costs"`, `"privateNotes"`, `"vin"`} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("mechanic brief leaked %q: %s", forbidden, body)
		}
	}
	for _, required := range []string{
		"Публичное описание симптома", `"ambientTempC":-7`, `"drivingConditions":["cold_start","idle"]`,
		attachment.ContentType, `"mediaKind":"audio"`, `"symptomCount":2`, `"attachmentCount":2`,
	} {
		if !strings.Contains(body, required) {
			t.Fatalf("mechanic brief missing %q: %s", required, body)
		}
	}
	var decoded struct {
		Symptoms []struct {
			ID          int64 `json:"id"`
			Attachments []struct {
				MediaKind   string `json:"mediaKind"`
				ContentType string `json:"contentType"`
				FileURL     string `json:"fileUrl"`
			} `json:"attachments"`
		} `json:"symptoms"`
		Totals struct {
			AttachmentCount int `json:"attachmentCount"`
		} `json:"totals"`
	}
	if err := json.Unmarshal(brief.Body.Bytes(), &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Totals.AttachmentCount != 2 {
		t.Fatalf("brief attachment count = %d", decoded.Totals.AttachmentCount)
	}
	legacyFound := false
	for _, item := range decoded.Symptoms {
		if item.ID != legacy.ID {
			continue
		}
		for _, att := range item.Attachments {
			if att.FileURL == legacy.FileURL && att.ContentType == "audio/ogg" && att.MediaKind == "audio" {
				legacyFound = true
			}
		}
	}
	if !legacyFound {
		t.Fatalf("legacy recording %q missing from brief: %s", legacy.FileURL, body)
	}

	notesOnly := request(api, "GET", car+"/symptoms/mechanic-brief?include=notes", "", owner)
	requireStatus(t, notesOnly, 200)
	notesBody := notesOnly.Body.String()
	if strings.Contains(notesBody, `"costs"`) {
		t.Fatalf("notes-only brief unexpectedly included costs: %s", notesBody)
	}
	for _, forbidden := range []string{vin, plate, "9 000 ₽"} {
		if strings.Contains(notesBody, forbidden) {
			t.Fatalf("notes-only brief leaked %q: %s", forbidden, notesBody)
		}
	}
	for _, required := range []string{`"privateNotes"`, "PRIVATE-COMMENT", "…"} {
		if !strings.Contains(notesBody, required) {
			t.Fatalf("notes-only brief missing %q: %s", required, notesBody)
		}
	}

	full := request(api, "GET", car+"/symptoms/mechanic-brief?include=vin,costs,notes", "", owner)
	requireStatus(t, full, 200)
	fullBody := full.Body.String()
	for _, required := range []string{vin, plate, "9 000 ₽", "BMW " + vin, "PRIVATE-COMMENT", `"totalKopecks":987654`, `"costs"`, `"privateNotes"`} {
		if !strings.Contains(fullBody, required) {
			t.Fatalf("explicit mechanic brief missing %q: %s", required, fullBody)
		}
	}
	requireErrorCode(t, request(api, "GET", car+"/symptoms/mechanic-brief?include=bogus", "", owner), 400, "validation_error", "include")
	requireStatus(t, request(api, "GET", car+"/symptoms/mechanic-brief", "", nil), 401)
	requireStatus(t, request(api, "GET", car+"/symptoms/mechanic-brief", "", other), 404)
	addSymptomFamilyEditor(t, garage.db, 401, 403, carID)
	requireStatus(t, request(api, "GET", car+"/symptoms/mechanic-brief", "", memberCookie), 200)
}

func TestPrimarySymptomPhotoCountsTowardQuotaAndReplays(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	garage.db.SetMediaQuota(store.MediaQuota{MaxFiles: 1})
	cookie := devLogin(t, garage.handler)
	car := carPath(listCars(t, garage.handler, cookie)[0].ID)
	data := jpegWithGPS(t, 100, 50)
	upload := func(key string) *httptest.ResponseRecorder {
		withKey := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Set("Idempotency-Key", key)
			garage.handler.ServeHTTP(w, r)
		})
		return multipartRequest(t, withKey, car+"/symptoms", cookie, "file", "symptom.jpg", data,
			map[string]string{"note": "Vibration"})
	}
	saved := response[testSymptom](t, upload("symptom"), http.StatusCreated)
	replay := response[testSymptom](t, upload("symptom"), http.StatusOK)
	if replay.ID != saved.ID {
		t.Fatalf("replay ID %d, want %d", replay.ID, saved.ID)
	}
	requireErrorCode(t, upload("another-symptom"), http.StatusRequestEntityTooLarge, "media_quota_exceeded", "file")
	download := request(garage.handler, "GET", saved.FileURL+"?download=1", "", cookie)
	requireStatus(t, download, http.StatusOK)
	if bytes.Contains(download.Body.Bytes(), []byte("Exif\x00\x00")) {
		t.Fatal("primary symptom photo retains EXIF metadata")
	}
	var storedSize int64
	if err := garage.db.DB.QueryRowContext(t.Context(), `SELECT file_size_bytes FROM symptoms WHERE id = ?`, saved.ID).Scan(&storedSize); err != nil {
		t.Fatal(err)
	}
	if storedSize != int64(download.Body.Len()) {
		t.Fatalf("stored media size %d, download size %d", storedSize, download.Body.Len())
	}
}
