package httpapi_test

import (
	"bytes"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
)

const carsPath = "/api/v1/cars"

func loginAs(t *testing.T, api http.Handler, telegramID int64) *http.Cookie {
	t.Helper()
	w := request(api, "POST", "/api/v1/auth/dev-login", fmt.Sprintf(`{"telegramId":%d}`, telegramID), nil)
	session := response[auth.Session](t, w, http.StatusOK)
	if !session.Authenticated || session.User == nil || session.User.TelegramID != telegramID {
		t.Fatalf("wrong account: %+v", session)
	}
	return sessionCookie(t, w)
}

func listCars(t *testing.T, api http.Handler, cookie *http.Cookie) []domain.CarOption {
	t.Helper()
	return response[struct {
		Cars []domain.CarOption `json:"cars"`
	}](t, request(api, "GET", carsPath, "", cookie), http.StatusOK).Cars
}

func grantCarEditor(t *testing.T, f fixture, carID domain.CarID, ownerTelegramID, editorTelegramID int64) {
	t.Helper()
	owner := memberID(t, f.db, ownerTelegramID)
	key := fmt.Sprintf("family:%d:%d", carID, editorTelegramID)
	invite, _, err := f.db.CreateFamilyInvite(t.Context(), owner, carID, key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.AdmitGarageMember(t.Context(), editorTelegramID, "", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}
}

func TestSessionIncludesOnlyAccountCars(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	login := request(api, "POST", "/api/v1/auth/dev-login", `{"telegramId":101}`, nil)
	session := response[auth.Session](t, login, http.StatusOK)
	alice, bob := sessionCookie(t, login), loginAs(t, api, 202)
	if len(session.Cars) != 1 || !reflect.DeepEqual(session.Cars, listCars(t, api, alice)) {
		t.Fatalf("unexpected initial garage: %+v", session.Cars)
	}
	archive := fmt.Sprintf("%s/%d", carsPath, session.Cars[0].ID)
	requireStatus(t, request(api, "POST", archive+"/archive", "", alice), http.StatusNoContent)
	requireStatus(t, request(api, "POST", carsPath, `{"name":"Новая"}`, alice), http.StatusCreated)
	for _, cookie := range []*http.Cookie{alice, bob} {
		w := request(api, "GET", "/api/v1/auth/session", "", cookie)
		current := response[auth.Session](t, w, http.StatusOK)
		if w.Header().Get("Cache-Control") != "no-store" || !reflect.DeepEqual(current.Cars, listCars(t, api, cookie)) {
			t.Fatalf("unexpected session garage: %+v", current.Cars)
		}
	}

	// An authenticated empty garage must not be confused with a missing list.
	path := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	requireStatus(t, request(api, "POST", path+"/archive", "", bob), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", path, "", bob), http.StatusNoContent)
	empty := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", bob), http.StatusOK)
	if empty.Cars == nil || len(empty.Cars) > 0 {
		t.Fatalf("empty garage should be an empty array: %#v", empty.Cars)
	}
	requireStatus(t, request(api, "POST", "/api/v1/auth/logout", "", alice), http.StatusNoContent)
	loggedOut := response[map[string]any](t, request(api, "GET", "/api/v1/auth/session", "", alice), http.StatusOK)
	if _, ok := loggedOut["cars"]; ok {
		t.Fatal("logged out session returned garage data")
	}
}

func TestGarageAccountIsolation(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	garage := openGarage(t, dataDir, devConfig(), "")
	api := garage.handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	aliceCars, bobCars := listCars(t, api, alice), listCars(t, api, bob)
	if len(aliceCars) != 1 || len(bobCars) != 1 || aliceCars[0].ID == bobCars[0].ID {
		t.Fatalf("accounts did not receive distinct cars: %+v, %+v", aliceCars, bobCars)
	}
	a := fmt.Sprintf("%s/%d", carsPath, aliceCars[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, bobCars[0].ID)

	x := response[testExpense](t, request(api, "POST", a+"/expenses", fuelExpense, alice, "Idempotency-Key", "shared-key"), http.StatusCreated)
	y := response[testExpense](t, request(api, "POST", b+"/expenses", `{"category":"wash","amountKopecks":20000,"date":"2026-12-11"}`, bob, "Idempotency-Key", "shared-key"), http.StatusCreated)
	if x.ID == y.ID || y.Amount != 20000 {
		t.Fatalf("idempotency returned another car's expense: %+v vs %+v", x, y)
	}
	requireSummary(t, request(api, "GET", b+"/summary?month=2026-12", "", bob), 20000, 1, 0, 0)

	pdf := []byte("%PDF-1.4\nprivate receipt\n")
	attachment := response[struct {
		ID      int64  `json:"id"`
		FileURL string `json:"fileUrl"`
	}](t, multipartRequest(t, api, a+"/attachments", alice, "file", "receipt.pdf", pdf,
		map[string]string{"expenseId": fmt.Sprint(x.ID)}), http.StatusCreated)
	private := request(api, "GET", attachment.FileURL, "", alice)
	requireStatus(t, private, http.StatusOK)
	if !bytes.Equal(private.Body.Bytes(), pdf) || private.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("authenticated download is incorrect or cacheable")
	}
	for _, entry := range []struct{ method, path string }{
		{"GET", a}, {"PATCH", a}, {"DELETE", a}, {"POST", a + "/archive"},
		{"GET", a + "/photo"}, {"POST", a + "/photo"}, {"GET", a + "/odometer"},
		{"GET", a + "/expenses"}, {"POST", a + "/receipts/recognize"},
		{"GET", a + "/summary"}, {"GET", a + "/analytics/monthly"}, {"GET", a + "/analytics/compare"},
		{"GET", a + "/analytics/fuel"}, {"POST", a + "/receipts/parse-qr"},
		{"GET", a + "/passport"}, {"PUT", a + "/passport"}, {"GET", a + "/service-book"},
		{"GET", a + "/tires"}, {"PUT", a + "/tires/sets/summer"},
		{"POST", a + "/tires/changeovers"}, {"PUT", a + "/tires/changeovers/1"},
		{"GET", a + "/search"}, {"GET", a + "/expenses/csv/export"}, {"POST", a + "/expenses/csv/import"},
		{"GET", a + "/maintenance"}, {"GET", a + "/issues"}, {"GET", a + "/service-logs"}, {"GET", a + "/templates"},
		{"GET", attachment.FileURL}, {"HEAD", attachment.FileURL}, {"GET", b + fmt.Sprintf("/attachments/%d/file", attachment.ID)},
		{"DELETE", b + fmt.Sprintf("/attachments/%d", attachment.ID)}, {"DELETE", b + fmt.Sprintf("/expenses/%d", x.ID)},
		{"GET", a + "/reminders"}, {"POST", a + "/reminders/check"}, {"GET", "/api/v1/backup"}, {"GET", "/api/v1/car"},
	} {
		t.Run(entry.method+" "+entry.path, func(t *testing.T) {
			requireStatus(t, request(api, entry.method, entry.path, "", bob), http.StatusNotFound)
		})
	}
	requireStatus(t, multipartRequest(t, api, b+"/attachments", bob, "file", "wrong.pdf", pdf,
		map[string]string{"expenseId": fmt.Sprint(x.ID)}), http.StatusNotFound)
	requireStatus(t, request(api, "GET", attachment.FileURL, "", alice), http.StatusOK)

	matches, err := filepath.Glob(filepath.Join(dataDir, "uploads", "users", "*", "cars", "*", "attachments", "*.pdf"))
	if err != nil || len(matches) != 1 || !strings.Contains(filepath.ToSlash(matches[0]), fmt.Sprintf("/cars/%d/attachments/", aliceCars[0].ID)) {
		t.Fatalf("wrong attachment files on disk: %v, %v", matches, err)
	}
	requireStatus(t, request(api, "POST", a+"/archive", "", alice), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", a, "", alice), http.StatusNoContent)
	requireStatus(t, request(api, "GET", attachment.FileURL, "", alice), http.StatusNotFound)
	if _, err := os.Stat(matches[0]); !os.IsNotExist(err) {
		t.Fatalf("deleted car left a receipt on disk: %v", err)
	}
	requireSummary(t, request(api, "GET", b+"/summary?month=2026-12", "", bob), 20000, 1, 0, 0)
}

func TestGarageActiveCarQuota(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := loginAs(t, api, 101)
	initial := listCars(t, api, cookie)
	if len(initial) != 1 || initial[0].ArchivedAt != nil {
		t.Fatalf("expected one active car on first login: %+v", initial)
	}
	old := fmt.Sprintf("%s/%d", carsPath, initial[0].ID)
	requireErrorCode(t, request(api, "POST", carsPath, `{"name":"Другая"}`, cookie), 403, "car_limit_reached", "")
	requireErrorCode(t, request(api, "DELETE", old, "", cookie), 409, "car_not_archived", "")
	requireStatus(t, request(api, "POST", old+"/archive", "", cookie), http.StatusNoContent)
	cookie = loginAs(t, api, 101)
	session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
	if session.User == nil || session.Access == nil || session.Access.Status != domain.AccessInvitedGuest || session.User.CarLimit != 1 || session.User.ActiveCarCount != 0 {
		t.Fatalf("wrong quota after archive and new login: %+v", session.User)
	}
	created := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Новая"}`, cookie), http.StatusCreated)
	if created.Car.ID == 0 || created.Car.ID == initial[0].ID || created.Car.Name != "Новая" {
		t.Fatalf("new car did not use the freed slot: %+v", created.Car)
	}
	cars := listCars(t, api, cookie)
	if len(cars) != 2 || cars[0].ID != created.Car.ID || cars[0].ArchivedAt != nil || cars[1].ID != initial[0].ID || cars[1].ArchivedAt == nil {
		t.Fatalf("unexpected active and archived cars: %+v", cars)
	}
	requireErrorCode(t, request(api, "POST", old+"/unarchive", "", cookie), 403, "car_limit_reached", "")
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/archive", carsPath, created.Car.ID), "", cookie), http.StatusNoContent)
	requireStatus(t, request(api, "POST", old+"/unarchive", "", cookie), http.StatusNoContent)
	restored := response[testCar](t, request(api, "GET", old, "", cookie), http.StatusOK)
	if restored.ID != int64(initial[0].ID) || restored.ArchivedAt != nil {
		t.Fatalf("wrong restored car: %+v", restored)
	}
}
