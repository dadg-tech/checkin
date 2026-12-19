package httpapi_test

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestMCPCarEdits(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner, other := devLogin(t, api), loginAs(t, api, 102)
	id := listCars(t, api, owner)[0].ID
	path := carPath(id)
	issue := func(cookie *http.Cookie) string {
		return response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"local","scopes":["edit_car"]}`, cookie), 201).Token
	}
	token, guest := issue(owner), issue(other)
	type fields = map[string]any
	call := func(token, name string, args fields) toolReply {
		return garageRPC(t, api, token, "tools/call", fields{"name": name, "arguments": args})
	}
	for _, name := range []string{"delete_car", "archive_car", "restore_car", "add_car", "initialize_garage", "get_car_passport", "delete_expense"} {
		if r := call(token, name, fields{"carId": id}); r.Error == nil || r.Error.Code != -32602 {
			t.Fatalf("exposed %s", name)
		}
	}
	change := fields{"carId": id, "idempotencyKey": "car", "name": " BMW 320Li ", "spec": "G28 · 2022", "plate": "А123ВС", "vin": "wba12345678901234", "items": []fields{{"key": "Цвет", "value": "Белый"}, {"key": "Диски", "value": "18"}}}
	if !call(guest, "update_car", change).Result.IsError {
		t.Fatal("foreign car accepted")
	}
	user, err := g.db.EnsureUserWithDefaultCar(t.Context(), ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	invite, _, err := g.db.CreateFamilyInvite(t.Context(), user.ID, id, "family")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.db.AdmitGarageMember(t.Context(), 102, "Member", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}
	if !call(guest, "update_car", change).Result.IsError || !call(guest, "prepare_car_cover_upload", fields{"carId": id, "idempotencyKey": "cover", "sha256": strings.Repeat("0", 64)}).Result.IsError {
		t.Fatal("editor modified owner's car")
	}
	if r := call(token, "update_car", change); r.Error != nil || !r.Result.Receipt.Created || r.Result.Receipt.ID != int64(id) {
		t.Fatalf("edit failed: %+v", r)
	}
	patch := fields{"carId": id, "idempotencyKey": "color", "items": []fields{{"key": "цвет", "value": "Синий"}}}
	if !call(token, "update_car", patch).Result.Receipt.Created {
		t.Fatal("patch failed")
	}
	if r := call(token, "update_car", change); r.Error != nil || r.Result.IsError || r.Result.Receipt.Created {
		t.Fatal("replay failed")
	}
	for _, bad := range []fields{{"name": " "}, {"vin": "short"}, {"name": "wrong", "items": []fields{{"key": "A", "value": "1"}, {"key": "a", "value": "2"}}}, {"plate": strings.Repeat("1", 25)}, {}, {"name": "key conflict", "idempotencyKey": "car"}} {
		bad["carId"] = id
		if bad["idempotencyKey"] == nil {
			bad["idempotencyKey"] = "invalid"
		}
		if !call(token, "update_car", bad).Result.IsError {
			t.Fatalf("accepted %+v", bad)
		}
	}
	saved := response[testCar](t, request(api, "GET", path, "", owner), 200)
	passport := response[domain.CarPassport](t, request(api, "GET", path+"/passport", "", owner), 200)
	if saved.Name != "BMW 320Li" || saved.Spec != "G28 · 2022" || saved.Plate != "А123ВС" || passport.VIN != "WBA12345678901234" || len(passport.Items) != 2 || passport.Items[0].Value != "Синий" || passport.Items[1].Value != "18" {
		t.Fatalf("bad merge: %+v %+v", saved, passport)
	}
	requireStatus(t, request(api, "POST", path+"/archive", "", owner), 204)
	if !call(token, "update_car", change).Result.IsError {
		t.Fatal("accepted archived car")
	}
}

func TestMCPCoverUpload(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	cookie := devLogin(t, api)
	issued := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"local","scopes":["edit_car"]}`, cookie), 201)
	id := listCars(t, api, cookie)[0].ID
	path := carPath(id) + "/photo"
	prepare := func(key, data string) string {
		t.Helper()
		args := map[string]any{"carId": id, "idempotencyKey": key, "sha256": fmt.Sprintf("%x", sha256.Sum256([]byte(data)))}
		result := garageRPC(t, api, issued.Token, "tools/call", map[string]any{"name": "prepare_car_cover_upload", "arguments": args})
		if result.Error != nil || result.Result.IsError || result.Result.Receipt.UploadToken == "" {
			t.Fatal("ticket not issued")
		}
		return result.Result.Receipt.UploadToken
	}
	send := func(token, data string, headers ...string) *httptest.ResponseRecorder {
		return request(api, "POST", oauthResource+"/cover", data, nil, append([]string{"Authorization", "Bearer " + token}, headers...)...)
	}
	var file bytes.Buffer
	img := image.NewNRGBA(image.Rect(0, 0, 64, 32))
	if err := png.Encode(&file, img); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, send(prepare("blank", file.String()), file.String()), 415)
	file.Reset()
	img.Set(30, 18, color.White)
	if err := png.Encode(&file, img); err != nil {
		t.Fatal(err)
	}
	data := file.String()
	requireStatus(t, send(issued.Token, data), 401)
	requireStatus(t, send(prepare("broken", "not an image"), "not an image"), 415)
	old := prepare("first", data)
	ticket := prepare("second", data)
	requireStatus(t, send(old, data), 401)
	requireStatus(t, send(ticket, data, "Origin", "https://example.org"), 403)
	requireStatus(t, send(ticket, "wrong bytes"), 400)
	requireStatus(t, request(api, "GET", path, "", cookie), 404)
	requireStatus(t, send(ticket, data), 204)
	preview := request(api, "GET", path+"?preview=1", "", cookie)
	requireStatus(t, preview, 200)
	cover, err := png.Decode(bytes.NewReader(preview.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, subject := cover.At(30, 18).RGBA()
	_, _, _, background := cover.At(0, 0).RGBA()
	if subject != 0xffff || background != 0 {
		t.Fatalf("studio preview lost alpha: subject %d, background %d", subject, background)
	}
	requireStatus(t, send(ticket, data), 401)
	stale := prepare("third", data)
	requireStatus(t, upload(t, api, cookie, file.Bytes()), 200)
	requireStatus(t, send(stale, data), 401)
	current := request(api, "GET", path, "", cookie).Header().Get("ETag")
	requireStatus(t, send(prepare("second", data), data), 204)
	if request(api, "GET", path, "", cookie).Header().Get("ETag") != current {
		t.Fatal("replay overwrote a later photo")
	}
	expired := prepare("expired", data)
	if _, err := g.db.DB.ExecContext(t.Context(), "UPDATE mcp_cover_uploads SET expires_at=0"); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, send(expired, data), 401)
	revoked := prepare("revoked", data)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokenEndpoint, issued.Item.ID), "", cookie), 204)
	requireStatus(t, send(revoked, data), 401)
}

func TestMCPCarLifecycleAndOnboarding(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner, other := loginAs(t, api, 301), loginAs(t, api, 302)
	if err := g.db.GrantWhitelist(t.Context(), 301); err != nil {
		t.Fatal(err)
	}
	if err := g.db.GrantWhitelist(t.Context(), 302); err != nil {
		t.Fatal(err)
	}
	ownerCars := listCars(t, api, owner)
	initialID := ownerCars[0].ID
	otherID := listCars(t, api, other)[0].ID

	ownerUser, err := g.db.EnsureUserWithDefaultCar(t.Context(), 301, "")
	if err != nil {
		t.Fatal(err)
	}
	invite, _, err := g.db.CreateFamilyInvite(t.Context(), ownerUser.ID, initialID, "family")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.db.AdmitGarageMember(t.Context(), 302, "Member", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}

	issue := func(cookie *http.Cookie, scopes string) string {
		return response[issuedToken](t, request(api, "POST", tokenEndpoint, fmt.Sprintf(`{"name":"lifecycle","scopes":[%s]}`, scopes), cookie), 201).Token
	}
	token := issue(owner, `"manage_cars"`)
	guest := issue(other, `"manage_cars"`)
	type fields = map[string]any
	call := func(tok, name string, args fields) toolReply {
		return garageRPC(t, api, tok, "tools/call", fields{"name": name, "arguments": args})
	}

	if r := call(token, "delete_car", fields{"carId": initialID}); r.Error == nil || r.Error.Code != -32602 {
		t.Fatalf("exposed delete_car: %+v", r)
	}

	guestList := call(guest, "list_cars", fields{})
	if guestList.Error != nil || guestList.Result.IsError || len(guestList.Result.Receipt.Items) != 2 {
		t.Fatalf("guest list_cars = %+v", guestList)
	}
	for _, item := range guestList.Result.Receipt.Items {
		if item.OwnerDisplayName != "" {
			t.Fatalf("standalone manage_cars leaked ownerDisplayName: %+v", item)
		}
		if item.ID == initialID && item.OnboardingPending {
			t.Fatalf("shared car should not be onboardingPending: %+v", item)
		}
	}
	ownerList := call(token, "list_cars", fields{})
	if ownerList.Error != nil || ownerList.Result.IsError || len(ownerList.Result.Receipt.Items) != 1 || !ownerList.Result.Receipt.Items[0].OnboardingPending {
		t.Fatalf("owner list_cars = %+v", ownerList)
	}

	for _, bad := range []fields{
		{"name": "BMW 320i"},
		{"carId": 0, "name": "BMW 320i"},
		{"carId": -1, "name": "BMW 320i"},
		{"carId": otherID, "name": "BMW 320i"},
	} {
		if r := call(token, "initialize_garage", bad); r.Error == nil && !r.Result.IsError {
			t.Fatalf("initialize_garage accepted %+v: %+v", bad, r)
		}
	}
	if !call(guest, "initialize_garage", fields{"carId": initialID, "name": "Hijack"}).Result.IsError {
		t.Fatal("family editor initialized owner's car")
	}

	setup := fields{
		"carId":      initialID,
		"name":       " BMW 320Li ",
		"spec":       "G28 · 2022",
		"vin":        "wba12345678901234",
		"odometerKm": 45000,
		"lastService": fields{
			"date":       "2025-01-10",
			"odometerKm": 42000,
		},
		"calendar": fields{
			"intervalMonths": 12,
			"intervalKm":     10000,
		},
	}
	initRes := call(token, "initialize_garage", setup)
	if initRes.Error != nil || initRes.Result.IsError || initRes.Result.Receipt.ID != int64(initialID) || !initRes.Result.Receipt.Completed {
		t.Fatalf("initialize_garage failed: %+v", initRes)
	}
	countOnboarding := func() (readings, maint, logs int) {
		t.Helper()
		if err := g.db.DB.QueryRowContext(t.Context(), `
			SELECT
				(SELECT count(*) FROM odometer_readings WHERE car_id = ?1),
				(SELECT count(*) FROM maintenance_items WHERE car_id = ?1),
				(SELECT count(*) FROM service_logs WHERE car_id = ?1)`, initialID).Scan(&readings, &maint, &logs); err != nil {
			t.Fatal(err)
		}
		return readings, maint, logs
	}
	readingsBefore, maintBefore, logsBefore := countOnboarding()
	if readingsBefore != 2 || maintBefore != 1 || logsBefore != 1 {
		t.Fatalf("unexpected initial onboarding side effects: readings=%d maint=%d logs=%d", readingsBefore, maintBefore, logsBefore)
	}
	replaySetup := fields{
		"carId":      initialID,
		"name":       "BMW 320Li",
		"spec":       "G28 · 2022",
		"vin":        "WBA12345678901234",
		"odometerKm": 45000,
		"lastService": fields{
			"date":       "2025-01-10",
			"odometerKm": 42000,
		},
		"calendar": fields{
			"intervalMonths": 12,
			"intervalKm":     10000,
		},
	}
	initReplay := call(token, "initialize_garage", replaySetup)
	if initReplay.Error != nil || initReplay.Result.IsError || initReplay.Result.Receipt.ID != int64(initialID) || !initReplay.Result.Receipt.Completed {
		t.Fatalf("initialize_garage replay failed: %+v", initReplay)
	}
	if !call(token, "initialize_garage", fields{"carId": initialID, "name": "Other Name"}).Result.IsError {
		t.Fatal("initialize_garage accepted changed data after completion")
	}
	afterInit := call(token, "list_cars", fields{})
	if len(afterInit.Result.Receipt.Items) != 1 || afterInit.Result.Receipt.Items[0].ID != initialID || afterInit.Result.Receipt.Items[0].OnboardingPending || afterInit.Result.Receipt.Items[0].Name != "BMW 320Li" {
		t.Fatalf("unexpected car after initialize_garage: %+v", afterInit.Result.Receipt.Items)
	}
	readingCount, maintCount, logCount := countOnboarding()
	if readingCount != readingsBefore || maintCount != maintBefore || logCount != logsBefore {
		t.Fatalf("onboarding replay duplicated side effects: readings=%d maint=%d logs=%d", readingCount, maintCount, logCount)
	}

	for _, bad := range []fields{
		{"idempotencyKey": "k1", "name": "   "},
		{"idempotencyKey": "   ", "name": "BMW X5"},
		{"idempotencyKey": "k2", "name": "BMW X5", "vin": "short"},
	} {
		if !call(token, "add_car", bad).Result.IsError {
			t.Fatalf("add_car accepted invalid %+v", bad)
		}
	}
	added := call(token, "add_car", fields{"idempotencyKey": "second-car", "name": " BMW X5 ", "spec": "G05", "vin": "wba99999999999999"})
	if added.Error != nil || added.Result.IsError || !added.Result.Receipt.Created || added.Result.Receipt.ID == 0 {
		t.Fatalf("add_car failed: %+v", added)
	}
	secondID := domain.CarID(added.Result.Receipt.ID)

	for i := 3; i <= domain.ClubCarLimit; i++ {
		extra := call(token, "add_car", fields{"idempotencyKey": fmt.Sprintf("extra-car-%d", i), "name": fmt.Sprintf("BMW M%d", i)})
		if extra.Error != nil || extra.Result.IsError || !extra.Result.Receipt.Created {
			t.Fatalf("add_car #%d failed: %+v", i, extra)
		}
	}
	if !call(token, "add_car", fields{"idempotencyKey": "over-quota", "name": "BMW M8"}).Result.IsError {
		t.Fatal("add_car bypassed active car quota")
	}
	replayed := call(token, "add_car", fields{"idempotencyKey": "second-car", "name": "BMW X5", "spec": "G05", "vin": "WBA99999999999999"})
	if replayed.Error != nil || replayed.Result.IsError || replayed.Result.Receipt.Created || replayed.Result.Receipt.ID != int64(secondID) {
		t.Fatalf("add_car replay at quota failed: %+v", replayed)
	}
	if !call(token, "add_car", fields{"idempotencyKey": "second-car", "name": "BMW X6"}).Result.IsError {
		t.Fatal("add_car accepted conflicting idempotencyKey")
	}
	otherAdded := call(guest, "add_car", fields{"idempotencyKey": "second-car", "name": "Audi Q7"})
	if otherAdded.Error != nil || otherAdded.Result.IsError || !otherAdded.Result.Receipt.Created || otherAdded.Result.Receipt.ID == int64(secondID) {
		t.Fatalf("user isolation failed: %+v", otherAdded)
	}

	for _, tool := range []string{"archive_car", "restore_car"} {
		for _, bad := range []fields{{}, {"carId": 0}, {"carId": -5}, {"carId": otherID}} {
			if r := call(token, tool, bad); r.Error == nil && !r.Result.IsError {
				t.Fatalf("%s accepted %+v: %+v", tool, bad, r)
			}
		}
		if !call(guest, tool, fields{"carId": initialID}).Result.IsError {
			t.Fatalf("family editor called %s on owner's car", tool)
		}
	}
	arch1 := call(token, "archive_car", fields{"carId": secondID})
	arch2 := call(token, "archive_car", fields{"carId": secondID})
	if arch1.Error != nil || arch1.Result.IsError || !arch1.Result.Receipt.Archived || arch1.Result.Receipt.ID != int64(secondID) ||
		arch2.Error != nil || arch2.Result.IsError || !arch2.Result.Receipt.Archived || arch2.Result.Receipt.ID != int64(secondID) {
		t.Fatalf("archive_car failed: %+v / %+v", arch1, arch2)
	}
	replacement := call(token, "add_car", fields{"idempotencyKey": "over-quota", "name": "BMW M8"})
	if replacement.Error != nil || replacement.Result.IsError || !replacement.Result.Receipt.Created {
		t.Fatalf("add_car after archive failed: %+v", replacement)
	}
	if !call(token, "restore_car", fields{"carId": secondID}).Result.IsError {
		t.Fatal("restore_car bypassed active car quota")
	}
	activeRestore := call(token, "restore_car", fields{"carId": initialID})
	if activeRestore.Error != nil || activeRestore.Result.IsError || activeRestore.Result.Receipt.Archived || activeRestore.Result.Receipt.ID != int64(initialID) {
		t.Fatalf("repeatable restore_car on active car failed: %+v", activeRestore)
	}
	if r := call(token, "archive_car", fields{"carId": replacement.Result.Receipt.ID}); r.Error != nil || r.Result.IsError || !r.Result.Receipt.Archived {
		t.Fatalf("archive replacement failed: %+v", r)
	}
	rest1 := call(token, "restore_car", fields{"carId": secondID})
	rest2 := call(token, "restore_car", fields{"carId": secondID})
	if rest1.Error != nil || rest1.Result.IsError || rest1.Result.Receipt.Archived || rest1.Result.Receipt.ID != int64(secondID) ||
		rest2.Error != nil || rest2.Result.IsError || rest2.Result.Receipt.Archived || rest2.Result.Receipt.ID != int64(secondID) {
		t.Fatalf("restore_car failed: %+v / %+v", rest1, rest2)
	}
}
