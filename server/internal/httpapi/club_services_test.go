package httpapi_test

import (
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
)

func TestClubServicesMembershipAndReviewPrivacy(t *testing.T) {
	t.Parallel()
	db, login := openBetaAdmin(t, 502)
	owner, other, guest := devLogin(t, login), loginAs(t, login, 502), loginAs(t, login, 503)
	identity := auth.New(db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID})
	t.Cleanup(identity.Close)
	api := httpapi.New(db, identity, httpapi.Config{DataDir: t.TempDir(), ClubDirectory: []store.ClubService{
		{ID: "one", Name: "Первый", Address: "Казань", Location: pilot.Location{Latitude: 55, Longitude: 49}},
		{ID: "two", Name: "Второй"},
	}})
	const path, review = "/api/v1/club/services", "/api/v1/club/services/one/review"
	const body = `{"stars":5,"highlight":"solved"}`
	requireStatus(t, request(api, "GET", path, "", nil), 401)
	requireErrorCode(t, request(api, "GET", path, "", guest), 403, "club_required", "")
	requireErrorCode(t, request(api, "PUT", review, body, guest), 403, "club_required", "")
	requireErrorCode(t, request(api, "DELETE", review, "", guest), 403, "club_required", "")
	requireStatus(t, request(api, "PUT", review, body, owner, "Origin", "https://another.example"), 403)
	requireStatus(t, request(api, "PUT", path+"/missing/review", body, owner), 404)
	requireErrorCode(t, request(api, "PUT", review, `{"stars":6}`, owner), 400, "validation_error", "stars")
	requireErrorCode(t, request(api, "PUT", review, `{"stars":1,"highlight":"raw text"}`, owner), 400, "validation_error", "highlight")
	requireErrorCode(t, request(api, "PUT", review, `{"stars":3,"userId":502}`, owner), 400, "invalid_json", "")

	check := func(actor *http.Cookie, method, data string, count, sum, solved, mine int) {
		t.Helper()
		url := review
		if method == "GET" {
			url = path
		}
		w := request(api, method, url, data, actor)
		result := response[struct{ Items []store.RatedService }](t, w, 200)
		if len(result.Items) != 2 || result.Items[1].Reviews != 0 || strings.Contains(w.Body.String(), "userId") ||
			strings.Contains(w.Body.String(), "telegram") || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("exposed unexpected details: %s", w.Body.String())
		}
		first := result.Items[0]
		if first.Reviews != count || first.StarsTotal != sum || first.Highlights["solved"] != solved ||
			(first.Mine == nil) != (mine == 0) || mine != 0 && first.Mine.Stars != mine {
			t.Fatalf("unexpected reviews: %s", w.Body.String())
		}
	}
	check(owner, "GET", "", 0, 0, 0, 0)
	check(owner, "PUT", body, 1, 5, 1, 5)
	check(owner, "PUT", body, 1, 5, 1, 5)
	check(other, "GET", "", 1, 5, 1, 0)
	check(other, "PUT", body, 2, 10, 2, 5)
	check(owner, "PUT", `{"stars":2,"highlight":"late"}`, 2, 7, 1, 2)
	check(other, "DELETE", "", 1, 2, 0, 0)
	check(other, "DELETE", "", 1, 2, 0, 0)
	check(owner, "GET", "", 1, 2, 0, 2)
	if w := request(login, "GET", path, "", owner); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"items":[]}` {
		t.Fatalf("removed service should not be listed: %s", w.Body.String())
	}
}
