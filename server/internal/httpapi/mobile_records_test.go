package httpapi_test

import (
	"bytes"
	"fmt"
	"image"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/store"
)

func TestMobileRecordsFamilyPrivacy(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	const editorTelegramID = 501
	owner, editor := devLogin(t, api), loginAs(t, api, editorTelegramID)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	path := car + "/mobile-records"
	otherCar := carPath(listCars(t, api, editor)[0].ID) + "/mobile-records"
	ownerUser, err := garage.db.EnsureUserWithDefaultCar(t.Context(), ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	invite, _, err := garage.db.CreateFamilyInvite(t.Context(), ownerUser.ID, carID, "records")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.AdmitGarageMember(t.Context(), editorTelegramID, "Editor", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}

	requireStatus(t, request(api, "PUT", path+"/expiry/license", `{"expiry":"2036-02-29"}`, owner), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", path+"/expiry/license", `{"expiry":"2025-02-28"}`, editor), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", path+"/expiry/osago", `{"expiry":"2028-02-29"}`, owner), http.StatusNoContent)
	requireErrorCode(t, request(api, "PUT", path+"/expiry/osago", `{"expiry":null}`, editor), 403, "forbidden", "")
	requireStatus(t, request(api, "POST", path+"/events/read", `{"keys":["expense:1","expense:1"]}`, owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", path+"/events/read", `{"keys":["expense:1","issue:5"]}`, owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", path+"/events/read", `{"keys":["service:2"]}`, editor), http.StatusNoContent)

	const noteBody = `{"kind":"issue","text":"  Check the brakes  "}`
	note := response[store.CarNote](t, request(api, "POST", path+"/notes", noteBody, editor, "Idempotency-Key", "brakes"), http.StatusCreated)
	if note.Kind != "issue" || note.Text != "Check the brakes" {
		t.Fatalf("created note = %+v", note)
	}
	requireErrorCode(t, request(api, "POST", path+"/notes", noteBody, owner, "Idempotency-Key", "brakes"), 400, "validation_error", "Idempotency-Key")
	check := func(path string, cookie *http.Cookie, license, osago *string, notes []store.CarNote, keys []string) {
		t.Helper()
		w := request(api, "GET", path, "", cookie)
		got := response[store.MobileRecords](t, w, http.StatusOK)
		if cache := w.Header().Get("Cache-Control"); cache != "private, no-store" {
			t.Fatalf("records cache control = %q", cache)
		}
		sameDate := func(a, b *string) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }
		if !sameDate(got.LicenseExpiry, license) || !sameDate(got.OSAGOExpiry, osago) || got.Notes == nil || got.ReadEvents == nil ||
			!slices.Equal(got.Notes, notes) || !slices.Equal(got.ReadEvents, keys) {
			t.Fatalf("records = %s", w.Body.String())
		}
	}
	check(path, owner, new("2036-02-29"), new("2028-02-29"), []store.CarNote{note}, []string{"expense:1", "issue:5"})
	check(path, editor, new("2025-02-28"), new("2028-02-29"), []store.CarNote{note}, []string{"service:2"})
	check(otherCar, editor, new("2025-02-28"), nil, nil, nil)
	requireStatus(t, request(api, "PUT", otherCar+"/expiry/license", `{"expiry":null}`, editor), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", path+"/expiry/osago", `{"expiry":null}`, owner), http.StatusNoContent)
	check(path, editor, nil, nil, []store.CarNote{note}, []string{"service:2"})
	check(path, owner, new("2036-02-29"), nil, []store.CarNote{note}, []string{"expense:1", "issue:5"})

	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", otherCar, "", owner), http.StatusNotFound)
	member := memberID(t, garage.db, editorTelegramID)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/family/members/%d", car, member), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", path, "", editor), http.StatusNotFound)
	requireStatus(t, request(api, "POST", path+"/events/read", `{"keys":["private:1"]}`, editor), http.StatusNotFound)
}

func TestMobileRecordsPrivateNoteUploads(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	api := garage.handler
	owner, outsider := devLogin(t, api), loginAs(t, api, 502)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/mobile-records/notes"
	const payload = `{"kind":"note","text":" "}`
	pdf := []byte("%PDF-1.4\n%%EOF\n")
	fields := []struct{ k, v string }{{"payload", payload}}
	upload := func(key, name string, data []byte) *httptest.ResponseRecorder {
		t.Helper()
		return multipartCompleteRequest(t, api, path, owner, fields, []multipartFile{{"file", name, data}}, "Idempotency-Key", key)
	}
	w := upload("invoice", "invoice.pdf", pdf)
	note := response[store.CarNote](t, w, http.StatusCreated)
	if note.Text != "" || note.FileName != "invoice.pdf" || note.MIMEType != "application/pdf" || strings.Contains(w.Body.String(), "filePath") {
		t.Fatalf("unsafe or incorrect file metadata: %s", w.Body.String())
	}
	if replay := response[store.CarNote](t, upload("invoice", "invoice.pdf", pdf), http.StatusOK); replay != note {
		t.Fatalf("receipt replay = %+v, want %+v", replay, note)
	}
	requireErrorCode(t, upload("invoice", "invoice.pdf", []byte("%PDF-1.7\n%%EOF\n")), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, upload("html", "fake.pdf", []byte("<html><script>alert(1)</script>")), 415, "invalid_attachment", "file")
	requireErrorCode(t, multipartCompleteRequest(t, api, path, owner, fields, []multipartFile{{"file", "one.pdf", pdf}, {"file", "two.pdf", pdf}}, "Idempotency-Key", "two"), 400, "invalid_attachment", "file")
	requireErrorCode(t, multipartCompleteRequest(t, api, path, owner, []struct{ k, v string }{{"payload", `{"kind":"note","text":"bad\u0000text"}`}}, []multipartFile{{"file", "invalid.pdf", pdf}}, "Idempotency-Key", "empty"), 400, "validation_error", "text")

	fileURL := fmt.Sprintf("%s/%d/file", path, note.ID)
	file := request(api, "GET", fileURL, "", owner)
	requireStatus(t, file, http.StatusOK)
	if h := file.Header(); !bytes.Equal(file.Body.Bytes(), pdf) || h.Get("Cache-Control") != "private, no-store" ||
		!strings.HasPrefix(h.Get("Content-Disposition"), "attachment;") || h.Get("Content-Security-Policy") != "default-src 'none'; sandbox" || h.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("PDF bytes or headers: %v", h)
	}
	requireStatus(t, request(api, "GET", fileURL, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", fileURL, "", outsider, "If-None-Match", file.Header().Get("ETag")), http.StatusNotFound)
	outsideCar := carPath(listCars(t, api, outsider)[0].ID)
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/mobile-records/notes/%d/file", outsideCar, note.ID), "", outsider), http.StatusNotFound)
	ownerUser, err := garage.db.EnsureUserWithDefaultCar(t.Context(), ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	carID := listCars(t, api, owner)[0].ID
	invite, _, err := garage.db.CreateFamilyInvite(t.Context(), ownerUser.ID, carID, "share-invoice")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.AdmitGarageMember(t.Context(), 502, "Family", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", fileURL, "", outsider), http.StatusOK)
	member := memberID(t, garage.db, 502)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/family/members/%d", car, member), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", fileURL, "", outsider, "If-None-Match", file.Header().Get("ETag")), http.StatusNotFound)

	photo := pngWithMetadata(t, image.NewGray(image.Rect(0, 0, 8, 8)))
	photoNote := response[store.CarNote](t, upload("photo", "photo.png", photo), http.StatusCreated)
	photoURL := fmt.Sprintf("%s/%d/file", path, photoNote.ID)
	preview := request(api, "GET", photoURL, "", owner)
	requireStatus(t, preview, http.StatusOK)
	if preview.Header().Get("Content-Disposition") != "inline" {
		t.Fatalf("photo preview was not inline: %v", preview.Header())
	}
	download := request(api, "GET", photoURL+"?download=1", "", owner)
	requireStatus(t, download, http.StatusOK)
	if bytes.Contains(download.Body.Bytes(), []byte(privateImageMetadata)) {
		t.Fatal("private image metadata was retained")
	}
	if got := countAttachmentFiles(t, dir); got != 2 {
		t.Fatalf("replays or rejected uploads left files behind: %d files", got)
	}

	requireStatus(t, request(api, "POST", car+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", fileURL, "", owner), http.StatusOK)
	requireStatus(t, request(api, "POST", path, `{"kind":"note","text":"Archived"}`, owner, "Idempotency-Key", "archived"), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", car, "", owner), http.StatusNoContent)
	if got := countAttachmentFiles(t, dir); got != 0 {
		t.Fatalf("car deletion left %d note files", got)
	}
}

func TestMobileRecordsValidation(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	path := carPath(listCars(t, api, owner)[0].ID) + "/mobile-records"
	for _, tc := range []struct{ method, path, body, field string }{
		{"PUT", "/expiry/license", `{}`, "expiry"},
		{"PUT", "/expiry/osago", `{"expiry":"2027-02-29"}`, "expiry"},
		{"PUT", "/expiry/license", `{"expiry":"2028-02-29T00:00:00Z"}`, "expiry"},
		{"POST", "/events/read", `{}`, "keys"},
		{"POST", "/events/read", `{"keys":["expense:3"," "]}`, "keys"},
		{"POST", "/events/read", `{"keys":["expense:3","bad\u0000key"]}`, "keys"},
		{"POST", "/events/read", `{"keys":["` + strings.Repeat("x", 161) + `"]}`, "keys"},
		{"POST", "/events/read", `{"keys":[` + strings.Repeat(`"event",`, 200) + `"event"]}`, "keys"},
		{"POST", "/notes", `{"kind":"repair","text":"text"}`, "kind"},
		{"POST", "/notes", `{"kind":"note","text":" "}`, "text"},
		{"POST", "/notes", `{"kind":"note","text":"` + strings.Repeat("ё", 2001) + `"}`, "text"},
		{"POST", "/notes", `{"kind":"issue","text":"bad\u0000text"}`, "text"},
	} {
		requireErrorCode(t, request(api, tc.method, path+tc.path, tc.body, owner, "Idempotency-Key", "validation"), 400, "validation_error", tc.field)
	}
	const validNote = `{"kind":"note","text":"Valid"}`
	requireErrorCode(t, request(api, "POST", path+"/notes", validNote, owner), 400, "validation_error", "Idempotency-Key")
	requireStatus(t, request(api, "POST", path+"/events/read", `{"keys":[]}`, owner), http.StatusNoContent)
	got := response[store.MobileRecords](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(got.ReadEvents) != 0 || len(got.Notes) != 0 || got.LicenseExpiry != nil || got.OSAGOExpiry != nil {
		t.Fatalf("rejected requests changed records: %+v", got)
	}

	guest := loginAs(t, api, 503)
	guestCar := carPath(listCars(t, api, guest)[0].ID) + "/mobile-records"
	if _, err := garage.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = ?)", 503); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "PUT", guestCar+"/expiry/license", `{"expiry":null}`, guest), 403, "READ_ONLY", "")
	requireStatus(t, request(api, "GET", guestCar, "", guest), http.StatusOK)
}

func TestMobileRecordsDocumentInbox(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 101), loginAs(t, api, 202)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/mobile-records/inbox"
	requireStatus(t, request(api, "GET", path, "", other), http.StatusNotFound)
	expense := response[testExpense](t, request(api, "POST", car+"/expenses", fuelExpense, owner, "Idempotency-Key", "inbox-fuel"), http.StatusCreated)
	log := response[struct{ Log struct{ ID int64 } }](t, request(api, "POST", car+"/service-logs", `{"title":"Oil","kind":"repair","doneDate":"2024-08-31","odometerKm":42000}`, owner), http.StatusCreated)
	read := func() store.DocumentInbox {
		return response[store.DocumentInbox](t, request(api, "GET", path, "", owner), http.StatusOK)
	}
	if got := read(); len(got.Expenses)+len(got.ServiceLogs) != 0 {
		t.Fatal("records without files appeared")
	}
	upload := func(target string, id int64, key string) {
		requireStatus(t, multipartCompleteRequest(t, api, car+"/attachments", owner, []struct{ k, v string }{{target, fmt.Sprint(id)}}, []multipartFile{{field: "file", name: "invoice.pdf", content: []byte("%PDF-1.4\n" + key + "\n")}}, "Idempotency-Key", key), http.StatusCreated)
	}
	upload("expenseId", expense.ID, "first")
	first := read()
	if len(first.Expenses) != 1 || first.Expenses[0].Expense.ID != expense.ID {
		t.Fatal("missing expense document")
	}
	upload("expenseId", expense.ID, "second")
	upload("serviceLogId", log.Log.ID, "third")
	got := read()
	if len(got.Expenses) != 1 || len(got.ServiceLogs) != 1 || got.ServiceLogs[0].ServiceLog.ID != log.Log.ID || got.Expenses[0].Expense.AttachmentCount != 2 || got.Expenses[0].AttachmentID == first.Expenses[0].AttachmentID {
		t.Fatalf("unexpected grouping: %+v", got)
	}
}
