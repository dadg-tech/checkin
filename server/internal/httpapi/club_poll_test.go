package httpapi_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

const pollPath = "/api/v1/club/poll"

func TestClubPollReplacesVoteAndIsolatesAccountsAndRounds(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t, 502)
	owner, other := devLogin(t, api), loginAs(t, api, 502)
	if _, err := db.DB.ExecContext(t.Context(), `
		INSERT INTO club_votes (poll_id, user_id, option_id)
		VALUES ('old-poll', ?, 'services')`, memberID(t, db, ownerID)); err != nil {
		t.Fatal(err)
	}

	check := func(cookie *http.Cookie, choice, selected string, counts ...int) {
		t.Helper()
		method, body := "GET", ""
		if choice != "" {
			method, body = "POST", `{"optionId":"`+choice+`"}`
		}
		w := request(api, method, pollPath, body, cookie)
		result := response[store.ClubPoll](t, w, http.StatusOK)
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(w.Body.Bytes(), &fields); err != nil || len(fields) != 2 || fields["selectedId"] == nil {
			t.Fatalf("unexpected poll fields: %s", w.Body.String())
		}
		if selected == "" && result.SelectedID != nil || selected != "" && (result.SelectedID == nil || *result.SelectedID != selected) {
			t.Fatalf("expected selection %q, got %s", selected, w.Body.String())
		}
		var ids []string
		var votes []int
		for _, option := range result.Options {
			ids = append(ids, option.ID)
			votes = append(votes, option.Votes)
		}
		if !slices.Equal(ids, []string{"services", "maintenance", "shared_trip"}) || !slices.Equal(votes, counts) {
			t.Fatalf("unexpected totals: %s", w.Body.String())
		}
	}

	check(owner, "", "", 0, 0, 0)
	check(owner, "services", "services", 1, 0, 0)
	check(owner, "services", "services", 1, 0, 0)
	check(other, "", "", 1, 0, 0)
	check(other, "services", "services", 2, 0, 0)
	check(owner, "maintenance", "maintenance", 1, 1, 0)
	check(other, "", "services", 1, 1, 0)
	for _, bad := range []string{`{}`, `{"optionId":"unknown"}`, `{"optionId":null}`} {
		requireErrorCode(t, request(api, "POST", pollPath, bad, owner), 400, "validation_error", "optionId")
	}
	requireErrorCode(t, request(api, "POST", pollPath, `{"optionId":"shared_trip","userId":502}`, owner), 400, "invalid_json", "")
	requireErrorCode(t, request(api, "POST", pollPath, `{"optionId":"shared_trip"}`, owner, "Origin", "https://another.example"), 403, "forbidden_origin", "")
	check(owner, "", "maintenance", 1, 1, 0)
}

func TestClubPollRequiresPersonalMembership(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	owner, guest := devLogin(t, api), loginAs(t, api, 502)
	const body = `{"optionId":"shared_trip"}`
	for _, method := range []string{"GET", "POST"} {
		requireStatus(t, request(api, method, pollPath, body, nil), 401)
		requireErrorCode(t, request(api, method, pollPath, body, guest), 403, "club_required", "")
	}

	// Editing a member's garage never confers their voting rights.
	invite := issueFamily(t, api, owner, listCars(t, api, owner)[0].ID, "poll-family")
	code := inviteCode(t, invite)
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", `{"code":"`+code+`"}`, guest), 204)
	if _, err := db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites"); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "GET", pollPath, "", guest), 403, "club_required", "")
	requireErrorCode(t, request(api, "POST", pollPath, body, guest), 403, "READ_ONLY", "")

	if err := db.SaveChannelMember(t.Context(), 502, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	gate := access.NewGate(db, access.Config{ChatID: 100, Checker: formerMember{}})
	identity := auth.New(db, auth.Config{Access: gate, OwnerTelegramID: ownerID})
	t.Cleanup(identity.Close)
	api = httpapi.New(db, identity, httpapi.Config{DataDir: t.TempDir()})
	requireStatus(t, request(api, "POST", pollPath, body, guest), 200)
	if err := db.SaveChannelMember(t.Context(), 502, true, "2020-01-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "GET", pollPath, "", guest), 403, "club_required", "")
	requireErrorCode(t, request(api, "POST", pollPath, body, guest), 403, "READ_ONLY", "")
}
