package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

func TestFamilyGarageAccess(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	base := openGarage(t, dir, auth.Config{DevBypass: true}, "")
	invites, err := store.NewInvitations(base.db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	api := httpapi.New(base.db, auth.New(base.db, auth.Config{DevBypass: true, Invitations: invites}), httpapi.Config{
		DataDir: dir, Invitations: invites,
	})
	ownerCookie := loginAs(t, api, 501)
	memberCookie := loginAs(t, api, 502)
	if _, err := base.db.DB.ExecContext(ctx, `UPDATE users SET display_name = 'Владелец' WHERE telegram_id = 501`); err != nil {
		t.Fatal(err)
	}
	ownerCars := listCars(t, api, ownerCookie)
	if len(ownerCars) != 1 || ownerCars[0].AccessRole != domain.RoleOwner || !ownerCars[0].WritesAllowed {
		t.Fatalf("owner cars = %+v", ownerCars)
	}
	car := carPath(ownerCars[0].ID)

	first := issueFamily(t, api, ownerCookie, ownerCars[0].ID, "slot-1")
	if !strings.Contains(first.URL, "start=fam_") {
		t.Fatalf("family link = %+v", first)
	}
	if again := issueFamily(t, api, ownerCookie, ownerCars[0].ID, "slot-1"); again.URL != first.URL {
		t.Fatalf("replay = %s", again.URL)
	}
	code := first.URL[strings.LastIndex(first.URL, "fam_")+4:]
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", `{"code":"`+code+`"}`, memberCookie), http.StatusNoContent)
	var family domain.CarOption
	for _, item := range listCars(t, api, memberCookie) {
		if item.ID == ownerCars[0].ID {
			family = item
		}
	}
	if family.AccessRole != domain.RoleEditor || family.OwnerDisplayName == "" || !family.WritesAllowed {
		t.Fatalf("family car = %+v", family)
	}
	tokens := car + "/automation-tokens"
	token := response[issuedAutomationToken](t, request(api, "POST", tokens, `{"name":"iOS","scope":"fuel"}`, ownerCookie), 201)
	revoke := fmt.Sprintf("%s/%d", tokens, token.Item.ID)
	requireErrorCode(t, request(api, "GET", tokens, "", memberCookie), 403, "forbidden", "")
	requireErrorCode(t, request(api, "DELETE", revoke, "", memberCookie), 403, "forbidden", "")

	second := issueFamily(t, api, ownerCookie, ownerCars[0].ID, "slot-2")
	issueFamily(t, api, ownerCookie, ownerCars[0].ID, "slot-3")
	requireErrorCode(t, request(api, "POST", car+"/family/invites", "", ownerCookie, "Idempotency-Key", "slot-4"), http.StatusConflict, "family_limit", "")
	requireStatus(t, request(api, "DELETE", "/api/v1/family/invites/"+strconv.FormatInt(second.ID, 10), "", ownerCookie), http.StatusNoContent)
	issueFamily(t, api, ownerCookie, ownerCars[0].ID, "slot-4")

	ownerExpense := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"wash","amountKopecks":10000,"date":"2026-12-01"}`, ownerCookie, "Idempotency-Key", "owner-wash"), http.StatusCreated)
	const editorBody = `{"category":"fuel","amountKopecks":20000,"date":"2026-12-02"}`
	retryExpense := func() *httptest.ResponseRecorder {
		return request(api, "POST", car+"/expenses", editorBody, memberCookie, "Idempotency-Key", "member-fuel")
	}
	editorExpense := response[domain.Expense](t, retryExpense(), http.StatusCreated)
	if replay := response[domain.Expense](t, retryExpense(), http.StatusOK); replay.ID != editorExpense.ID {
		t.Fatal("editor retry created another expense")
	}
	if editorExpense.CreatedBy == nil || ownerExpense.CreatedBy == nil || editorExpense.CreatedBy.ID == ownerExpense.CreatedBy.ID {
		t.Fatalf("authors owner=%+v editor=%+v", ownerExpense.CreatedBy, editorExpense.CreatedBy)
	}
	requireErrorCode(t, request(api, "PATCH", car+"/expenses/"+strconv.FormatInt(ownerExpense.ID, 10), `{"comment":"чужая"}`, memberCookie), http.StatusForbidden, "forbidden", "")
	requireStatus(t, request(api, "PATCH", car+"/expenses/"+strconv.FormatInt(editorExpense.ID, 10), `{"comment":"своя"}`, memberCookie), http.StatusOK)
	requireErrorCode(t, request(api, "DELETE", car+"/expenses/"+strconv.FormatInt(ownerExpense.ID, 10), "", memberCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "PATCH", car, `{"name":"Нельзя"}`, memberCookie), http.StatusForbidden, "forbidden", "")

	tirePurchase := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"other","amountKopecks":20000,"date":"2026-12-02"}`, memberCookie), http.StatusCreated)
	tireLink := fmt.Sprintf(`{"purchaseDate":"2026-12-02","purchaseExpenseId":%d,"lifespanKm":40000}`, tirePurchase.ID)
	requireErrorCode(t, request(api, "PUT", car+"/tires/sets/summer", tireLink, ownerCookie), http.StatusBadRequest, "validation_error", "purchaseExpenseId")
	requireStatus(t, request(api, "DELETE", car+"/expenses/"+strconv.FormatInt(tirePurchase.ID, 10), "", memberCookie), http.StatusNoContent)

	maintenance := response[domain.MaintenanceItem](t, request(api, "POST", car+"/maintenance", `{"kind":"service","title":"Масло","intervalMonths":12,"dueDate":"2026-10-01"}`, ownerCookie), http.StatusCreated)
	issue := response[domain.CarIssue](t, request(api, "POST", car+"/issues", `{"title":"Течь"}`, memberCookie), http.StatusCreated)
	resolve := fmt.Sprintf("%s/issues/%d/resolve", car, issue.ID)
	link := fmt.Sprintf(`{"maintenanceItemId":%d,"amountKopecks":50000}`, maintenance.ID)
	requireErrorCode(t, request(api, "POST", resolve, link, memberCookie, "Idempotency-Key", "repair"), http.StatusForbidden, "forbidden", "")
	var logs, expenses int
	if err := base.db.DB.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND issue_id = ?),
		(SELECT COUNT(*) FROM expenses WHERE car_id = ? AND amount_kopecks = 50000)`,
		ownerCars[0].ID, issue.ID, ownerCars[0].ID).Scan(&logs, &expenses); err != nil || logs != 0 || expenses != 0 {
		t.Fatalf("rejected repair left %d logs and %d expenses, err = %v", logs, expenses, err)
	}
	requireStatus(t, request(api, "POST", resolve, link, ownerCookie, "Idempotency-Key", "repair"), http.StatusCreated)

	if _, err := base.db.DB.ExecContext(ctx, `DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 501)`); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", car+"/expenses", `{"category":"wash","amountKopecks":100,"date":"2026-12-03"}`, memberCookie, "Idempotency-Key", "blocked"), http.StatusForbidden, "READ_ONLY", "")
	requireStatus(t, request(api, "GET", car+"/expenses", "", memberCookie), http.StatusOK)
	requireErrorCode(t, request(api, "DELETE", revoke, "", memberCookie), 403, "forbidden", "")
	requireStatus(t, request(api, "DELETE", revoke, "", ownerCookie), 204)
	history := response[historyResult](t, request(api, "GET", car+"/history?year=2026", "", memberCookie), http.StatusOK)
	if len(history.Expenses) < 2 || !slices.ContainsFunc(history.Expenses, func(e testExpense) bool {
		return e.ID == editorExpense.ID && e.CreatedBy != nil && e.CreatedBy.ID == editorExpense.CreatedBy.ID
	}) {
		t.Fatalf("read-only family history: %+v", history)
	}

	memberUser := memberID(t, base.db, 502)
	requireStatus(t, request(api, "DELETE", car+"/family/members/"+strconv.FormatInt(int64(memberUser), 10), "", ownerCookie), http.StatusNoContent)
	var author int64
	if err := base.db.DB.QueryRowContext(ctx, `SELECT created_by_user_id FROM expenses WHERE id = ?`, editorExpense.ID).Scan(&author); err != nil || author != int64(memberUser) {
		t.Fatalf("created_by after removal = %d, err = %v", author, err)
	}
	requireStatus(t, request(api, "GET", car, "", memberCookie), http.StatusNotFound)
	requireStatus(t, request(api, "GET", car+"/history", "", memberCookie), http.StatusNotFound)
	requireStatus(t, retryExpense(), http.StatusNotFound)
}

func TestFamilyMemberWithoutTribute(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openGarage(t, t.TempDir(), auth.Config{}, "").db
	if err := db.GrantWhitelist(ctx, 700); err != nil {
		t.Fatal(err)
	}
	owner, err := db.EnsureUserWithDefaultCar(ctx, 700, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	car, err := db.ActiveCarScope(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	invite, _, err := db.CreateFamilyInvite(ctx, owner.ID, car.CarID, "family:one")
	if err != nil {
		t.Fatal(err)
	}
	guest, err := db.AdmitGarageMember(ctx, 701, "Сын", inviteCode(t, invite))
	if err != nil {
		t.Fatal(err)
	}
	if guest.Access.Status != domain.AccessReadOnly || guest.CarLimit != 0 || guest.ActiveCarCount != 0 {
		t.Fatalf("family guest = %+v", guest)
	}
	cars, err := db.Cars(ctx, guest.ID)
	if err != nil || len(cars) != 1 || cars[0].AccessRole != domain.RoleEditor || cars[0].OwnerUserID != owner.ID {
		t.Fatalf("family cars = %+v, err = %v", cars, err)
	}
	scope, err := db.AuthorizeCar(ctx, guest.ID, cars[0].ID, store.PermRecord)
	if err != nil || scope.Role != string(domain.RoleEditor) {
		t.Fatalf("record grant = %+v, err = %v", scope, err)
	}
	if _, err = db.AuthorizeCar(ctx, guest.ID, cars[0].ID, store.PermManage); err != store.ErrCarForbidden {
		t.Fatalf("manage grant = %v", err)
	}
	repo := db.ForCar(scope)
	saved, _, err := repo.CreateExpenseWithTemplate(store.WithActor(ctx, guest.ID), domain.Expense{
		Date: "2026-12-01", Category: domain.Wash, Amount: 5000, Source: domain.Manual,
	}, "family-wash", nil)
	if err != nil || saved.CreatedBy == nil || saved.CreatedBy.ID != guest.ID {
		t.Fatalf("saved = %+v, err = %v", saved, err)
	}
	if _, err = repo.UpdateExpense(ctx, saved.ID, func(e *domain.Expense) error {
		e.Comment = "правка"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ownerScope := domain.CarScope{UserID: owner.ID, CarID: cars[0].ID, ActorID: owner.ID, Role: string(domain.RoleOwner)}
	owned, _, err := db.ForCar(ownerScope).CreateExpenseWithTemplate(store.WithActor(ctx, owner.ID), domain.Expense{
		Date: "2026-12-02", Category: domain.Service, Amount: 8000, Source: domain.Manual,
	}, "owner-service", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = repo.UpdateExpense(ctx, owned.ID, func(e *domain.Expense) error {
		e.Comment = "нет"
		return nil
	}); err != store.ErrRecordForbidden {
		t.Fatalf("edit foreign = %v", err)
	}
	if err = db.RemoveFamilyMember(ctx, owner.ID, guest.ID, car.CarID); err != nil {
		t.Fatal(err)
	}
	var author int64
	if err = db.DB.QueryRowContext(ctx, `SELECT created_by_user_id FROM expenses WHERE id = ?`, saved.ID).Scan(&author); err != nil || domain.UserID(author) != guest.ID {
		t.Fatalf("author after revoke = %d, err = %v", author, err)
	}
	if _, err = db.AuthorizeCar(ctx, guest.ID, cars[0].ID, store.PermRead); err != store.ErrNotFound {
		t.Fatalf("revoked read = %v", err)
	}
}

func issueFamily(t *testing.T, api http.Handler, cookie *http.Cookie, carID domain.CarID, key string) store.FamilyInvite {
	t.Helper()
	invite := response[store.FamilyInvite](t, request(api, "POST", carPath(carID)+"/family/invites", "", cookie, "Idempotency-Key", key), http.StatusCreated)
	if invite.CarID != carID {
		t.Fatalf("invite for %d returned car %d", carID, invite.CarID)
	}
	return invite
}

func inviteCode(t *testing.T, invite store.FamilyInvite) string {
	t.Helper()
	_, code, ok := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if !ok {
		t.Fatal("missing family code")
	}
	return code
}

func memberID(t *testing.T, db *store.Store, telegramID int64) domain.UserID {
	t.Helper()
	user, err := db.UserByTelegram(context.Background(), telegramID)
	if err != nil {
		t.Fatal(err)
	}
	return user.ID
}

func carPath(id domain.CarID) string {
	return "/api/v1/cars/" + strconv.FormatInt(int64(id), 10)
}

type channelChecker struct {
	mu      sync.Mutex
	members map[int64]bool
	checked []int64
	err     error
}

func (c *channelChecker) Member(_ context.Context, telegramID int64) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.checked = append(c.checked, telegramID)
	return c.members[telegramID], c.err
}

func TestFamilyWriteRefreshesOwnerChannelMembership(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	base := openGarage(t, dir, auth.Config{DevBypass: true}, "")
	invites, err := store.NewInvitations(base.db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}

	const garageOwnerTG = 810
	const editorTG = 811
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	checker := &channelChecker{members: map[int64]bool{garageOwnerTG: true}}
	gate := access.NewGate(base.db, access.Config{
		ChatID: 100, OwnerTelegramID: ownerID, TTL: 15 * time.Minute, Checker: checker,
		Now: func() time.Time { return now },
	})
	identity := auth.New(base.db, auth.Config{
		DevBypass: true, OwnerTelegramID: ownerID, Invitations: invites, Access: gate,
	})
	t.Cleanup(identity.Close)
	api := httpapi.New(base.db, identity, httpapi.Config{DataDir: dir, Invitations: invites})

	ownerCookie := loginAs(t, api, garageOwnerTG)
	editorCookie := loginAs(t, api, editorTG)

	// Make garageOwnerTG depend solely on channel membership (no dev-bypass beta invite).
	if _, err := base.db.DB.ExecContext(ctx, `DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = ?)`, garageOwnerTG); err != nil {
		t.Fatal(err)
	}
	if err := base.db.SaveChannelMember(ctx, garageOwnerTG, true, now.UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}

	ownerCars := listCars(t, api, ownerCookie)
	fam := issueFamily(t, api, ownerCookie, ownerCars[0].ID, "owner-channel-slot")
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", `{"code":"`+fam.URL+`"}`, editorCookie), http.StatusNoContent)

	car := carPath(ownerCars[0].ID)

	// Issue an MCP write token for the editor (who has invited_guest write access on their own account).
	editorMCP := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"editor-mcp"}`, editorCookie), http.StatusCreated)

	// Within TTL, editor write succeeds.
	requireStatus(t, request(api, "POST", car+"/expenses", `{"category":"wash","amountKopecks":15000,"date":"2026-12-01"}`, editorCookie, "Idempotency-Key", "fresh-write"), http.StatusCreated)

	// Owner leaves the club channel and the cached check becomes stale past TTL.
	checker.mu.Lock()
	checker.members[garageOwnerTG] = false
	checker.checked = nil
	checker.mu.Unlock()
	now = now.Add(20 * time.Minute)

	// Family editor HTTP write must refresh the owner's channel membership and fail with 403 READ_ONLY.
	requireErrorCode(t, request(api, "POST", car+"/expenses", `{"category":"wash","amountKopecks":25000,"date":"2026-12-02"}`, editorCookie, "Idempotency-Key", "stale-write"), http.StatusForbidden, "READ_ONLY", "")

	checker.mu.Lock()
	var refreshedOwner bool
	for _, id := range checker.checked {
		if id == garageOwnerTG {
			refreshedOwner = true
		}
	}
	checker.mu.Unlock()
	if !refreshedOwner {
		t.Fatalf("expected owner %d channel membership refresh, checked = %v", garageOwnerTG, checker.checked)
	}
	// Reads on the family car remain available.
	requireStatus(t, request(api, "GET", car+"/expenses", "", editorCookie), http.StatusOK)

	// Re-seed stale positive cache to verify MCP family write independently triggers owner refresh too.
	if err := base.db.SaveChannelMember(ctx, garageOwnerTG, true, now.Add(-30*time.Minute).UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	checker.mu.Lock()
	checker.checked = nil
	checker.mu.Unlock()

	mcpBody := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_expense","arguments":{"carId":%d,"idempotencyKey":"mcp-stale","date":"2026-12-02","category":"wash","amountKopecks":10000}}}`, ownerCars[0].ID)
	requireErrorCode(t, loopbackRequest(api, "POST", mcpEndpoint, mcpBody, "Authorization", "Bearer "+editorMCP.Token), http.StatusForbidden, "READ_ONLY", "")

	checker.mu.Lock()
	refreshedOwner = false
	for _, id := range checker.checked {
		if id == garageOwnerTG {
			refreshedOwner = true
		}
	}
	checker.mu.Unlock()
	if !refreshedOwner {
		t.Fatalf("expected MCP mutation to refresh owner %d, checked = %v", garageOwnerTG, checker.checked)
	}
}

func TestFamilyRedeemCodeNormalization(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	base := openGarage(t, dir, auth.Config{DevBypass: true}, "")
	invites, err := store.NewInvitations(base.db, ownerID, "checkin_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(base.db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID, Invitations: invites})
	t.Cleanup(identity.Close)
	api := httpapi.New(base.db, identity, httpapi.Config{DataDir: dir, Invitations: invites})

	ownerCookie := loginAs(t, api, 901)
	if err := base.db.SaveChannelMember(t.Context(), 901, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}

	// Issue a real beta invite to ensure inv_ links are always rejected by family redeem.
	betaIssued := response[store.IssuedInvite](t, request(api, "POST", "/api/v1/invites", "", ownerCookie, "Idempotency-Key", "beta-1"), http.StatusCreated)
	_, betaCode, ok := strings.Cut(betaIssued.URL, "?start=inv_")
	if !ok {
		t.Fatalf("unexpected beta URL %q", betaIssued.URL)
	}

	ownerCarID := listCars(t, api, ownerCookie)[0].ID
	famForReject := issueFamily(t, api, ownerCookie, ownerCarID, "fam-reject-check")
	famRejectCode := inviteCode(t, famForReject)
	rejectEditor := loginAs(t, api, 910)
	for _, bad := range []string{
		"",
		"   ",
		"fam_",
		"https://t.me/checkin_bot?start=fam_",
		betaIssued.URL,
		"  " + betaIssued.URL + "  ",
		"inv_" + betaCode,
		"inv_" + famRejectCode,
		"https://t.me/checkin_bot?start=inv_" + famRejectCode,
		"https://evil.example/?start=fam_" + famRejectCode,
		"https://t.me/?start=fam_" + famRejectCode,
		"https://t.me/checkin_bot?start=fam_" + famRejectCode + "&start=inv_" + betaCode,
		"https://t.me/checkin_bot?start=" + famRejectCode,
	} {
		w := request(api, "POST", "/api/v1/family/redeem", fmt.Sprintf(`{"code":%q}`, bad), rejectEditor)
		requireErrorCode(t, w, http.StatusBadRequest, "invite_invalid", "")
	}
	requireStatus(t, request(api, "DELETE", "/api/v1/family/invites/"+strconv.FormatInt(famForReject.ID, 10), "", ownerCookie), http.StatusNoContent)

	// Verify raw code, fam_<code>, and full https://t.me/...?start=fam_<code> URL (with whitespace).
	cases := []struct {
		name     string
		memberTG int64
		format   func(inv store.FamilyInvite, raw string) string
	}{
		{
			name:     "raw_code",
			memberTG: 902,
			format:   func(_ store.FamilyInvite, raw string) string { return "  " + raw + "  " },
		},
		{
			name:     "fam_prefixed",
			memberTG: 903,
			format:   func(_ store.FamilyInvite, raw string) string { return " fam_" + raw + "\n" },
		},
		{
			name:     "telegram_deep_link",
			memberTG: 904,
			format:   func(inv store.FamilyInvite, _ string) string { return "  " + inv.URL + "  " },
		},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			issued := issueFamily(t, api, ownerCookie, ownerCarID, fmt.Sprintf("norm-%d", i))
			raw := inviteCode(t, issued)
			memberCookie := loginAs(t, api, tc.memberTG)
			payload := fmt.Sprintf(`{"code":%q}`, tc.format(issued, raw))
			requireStatus(t, request(api, "POST", "/api/v1/family/redeem", payload, memberCookie), http.StatusNoContent)
			var joined bool
			for _, c := range listCars(t, api, memberCookie) {
				if c.ID == ownerCarID && c.AccessRole == domain.RoleEditor {
					joined = true
				}
			}
			if !joined {
				t.Fatalf("%s did not join owner car %d", tc.name, ownerCarID)
			}
		})
	}
}

func TestFamilyInviteOnlyOpensSelectedCar(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	base := openGarage(t, dir, devConfig(), "")
	invites, err := store.NewInvitations(base.db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(base.db, auth.Config{DevBypass: true, Invitations: invites})
	t.Cleanup(identity.Close)
	api := httpapi.New(base.db, identity, httpapi.Config{DataDir: dir, Invitations: invites})
	owner := loginAs(t, api, 501)
	editor := loginAs(t, api, 502)
	if err := base.db.GrantWhitelist(t.Context(), 501); err != nil {
		t.Fatal(err)
	}
	ownerUser := memberID(t, base.db, 501)
	editorUser := memberID(t, base.db, 502)
	first := listCars(t, api, owner)[0]
	second, err := base.db.CreateCar(t.Context(), ownerUser, "Общая")
	if err != nil {
		t.Fatal(err)
	}
	private, shared := carPath(first.ID), carPath(second.ID)
	memberPath := fmt.Sprintf("/family/members/%d", editorUser)
	requireStatus(t, request(api, "POST", shared+"/family/invites", "", nil, "Idempotency-Key", "same"), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", shared+"/family/invites", "", editor, "Idempotency-Key", "same"), http.StatusNotFound)
	requireStatus(t, request(api, "POST", "/api/v1/family/invites", "", owner, "Idempotency-Key", "legacy"), http.StatusNotFound)
	invite := issueFamily(t, api, owner, second.ID, "same")
	status := func() store.FamilyStatus {
		return response[store.FamilyStatus](t, request(api, "GET", "/api/v1/family", "", owner), http.StatusOK)
	}
	if got := status(); len(got.Invites) != 1 || got.Invites[0].CarID != second.ID || got.Used != 1 {
		t.Fatalf("pending = %+v", got)
	}
	redeem := func(link store.FamilyInvite, cookie *http.Cookie, want int) {
		t.Helper()
		requireStatus(t, request(api, "POST", "/api/v1/family/redeem", fmt.Sprintf(`{"code":%q}`, link.URL), cookie), want)
	}
	redeem(invite, owner, http.StatusBadRequest)
	redeem(invite, editor, http.StatusNoContent)
	redeem(invite, editor, http.StatusBadRequest)
	later, err := base.db.CreateCar(t.Context(), ownerUser, "Куплена позже")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{private, carPath(later.ID)} {
		requireStatus(t, request(api, "GET", path, "", editor), http.StatusNotFound)
		requireStatus(t, request(api, "POST", path+"/expenses", `{"category":"wash","amountKopecks":100,"date":"2026-01-03"}`, editor), http.StatusNotFound)
	}
	session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", editor), http.StatusOK)
	if len(session.Cars) != 2 || session.Cars[0].AccessRole != domain.RoleOwner || session.Cars[1].ID != second.ID {
		t.Fatalf("editor session cars = %+v", session.Cars)
	}
	requireErrorCode(t, request(api, "POST", shared+"/family/invites", "", editor, "Idempotency-Key", "forward"), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "DELETE", shared+memberPath, "", editor), http.StatusForbidden, "forbidden", "")
	requireStatus(t, request(api, "DELETE", private+memberPath, "", owner), http.StatusNotFound)
	requireStatus(t, request(api, "GET", shared, "", editor), http.StatusOK)

	other := issueFamily(t, api, owner, first.ID, "same")
	if other.ID == invite.ID || other.URL == invite.URL {
		t.Fatal("different cars shared an idempotency key")
	}
	redeem(other, editor, http.StatusNoContent)
	if got := status(); got.Used != 1 || len(got.Members) != 2 || got.Members[0].CarID == got.Members[1].CarID {
		t.Fatalf("two grants to one person = %+v", got)
	}
	requireStatus(t, request(api, "DELETE", shared+memberPath, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", shared, "", editor), http.StatusNotFound)
	requireStatus(t, request(api, "GET", private, "", editor), http.StatusOK)
	if got := status(); got.Used != 1 || len(got.Members) != 1 || got.Members[0].CarID != first.ID {
		t.Fatalf("remaining grant = %+v", got)
	}
	redeem(issueFamily(t, api, owner, second.ID, "again"), editor, http.StatusNoContent)
	requireStatus(t, request(api, "GET", shared, "", editor), http.StatusOK)
	pending := issueFamily(t, api, owner, second.ID, "pending")
	requireStatus(t, request(api, "POST", shared+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", shared+"/family/invites", "", owner, "Idempotency-Key", "archived"), http.StatusNotFound)
	requireStatus(t, request(api, "POST", shared+"/unarchive", "", owner), http.StatusNoContent)
	redeem(pending, editor, http.StatusBadRequest)
	requireErrorCode(t, request(api, "POST", shared+"/family/invites", "", owner, "Idempotency-Key", "pending"), http.StatusConflict, "invite_revoked", "")
	requireStatus(t, request(api, "POST", shared+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", shared, "", owner), http.StatusNoContent)
	if got := status(); len(got.Invites) != 0 || len(got.Members) != 1 || got.Members[0].CarID != first.ID {
		t.Fatalf("after deleting shared car = %+v", got)
	}
}

func TestFamilyEditorExpenseReferencesAndSupplyUse(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 4701), loginAs(t, api, 4702)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	grantCarEditor(t, f, carID, 4701, 4702)

	expenses := car + "/expenses"
	const expense = `{"category":"wash","amountKopecks":5000}`
	ownerExpense := response[domain.Expense](t, request(api, "POST", expenses, expense, owner), 201)
	editorExpense := response[domain.Expense](t, request(api, "POST", expenses, expense, editor), 201)
	const refund = `{"category":"wash","amountKopecks":1000,"refundOfExpenseId":%d,"refundReason":"Отмена"}`
	requireErrorCode(t, request(api, "POST", expenses, fmt.Sprintf(refund, ownerExpense.ID), editor), 403, "forbidden", "")
	requireStatus(t, request(api, "POST", expenses, fmt.Sprintf(refund, editorExpense.ID), editor), 201)
	link := fmt.Sprintf(`{"links":[{"type":"related","targetType":"expense","targetId":%d}]}`, ownerExpense.ID)
	requireErrorCode(t, request(api, "PATCH", fmt.Sprintf("%s/%d", expenses, editorExpense.ID), link, editor), 403, "forbidden", "")

	stock := response[domain.Supply](t, request(api, "POST", car+"/supplies",
		`{"name":"Фильтр","location":"garage","unit":"pcs","quantity":2}`, owner, "Idempotency-Key", "filter"), 201)
	logs := car + "/service-logs"
	work := fmt.Sprintf(`{"title":"Замена фильтра","amountKopecks":100,"supplies":[{"supplyId":%d,"quantity":1}]}`, stock.ID)
	requireErrorCode(t, request(api, "POST", logs, work, editor), 403, "forbidden", "")
	maintenance := response[domain.MaintenanceItem](t, request(api, "POST", car+"/maintenance",
		`{"kind":"service","title":"ТО","intervalMonths":6}`, editor), 201)
	issue := response[domain.CarIssue](t, request(api, "POST", car+"/issues", `{"title":"Стук"}`, editor), 201)
	for _, path := range []string{
		fmt.Sprintf("%s/maintenance/%d/complete", car, maintenance.ID),
		fmt.Sprintf("%s/issues/%d/resolve", car, issue.ID),
	} {
		use := fmt.Sprintf(`{"supplies":[{"supplyId":%d,"quantity":1}]}`, stock.ID)
		requireErrorCode(t, request(api, "POST", path, use, editor), 403, "forbidden", "")
	}
	payment := response[domain.Expense](t, request(api, "POST", expenses,
		`{"category":"service","amountKopecks":5000}`, editor), 201)
	order := fmt.Sprintf(`{"expenseId":%d,"paidKopecks":5000,"paidDate":%q,"works":[%s]}`, payment.ID, payment.Date, work)
	requireErrorCode(t, request(api, "POST", car+"/work-orders", order, editor, "Idempotency-Key", "order"), 403, "forbidden", "")
	if got := response[itemsResponse[domain.Supply]](t, request(api, "GET", car+"/supplies", "", owner), 200).Items; len(got) != 1 || got[0].Quantity != 2 {
		t.Fatalf("stock after forbidden use = %+v", got)
	}
	if got := response[itemsResponse[domain.ServiceLog]](t, request(api, "GET", logs, "", owner), 200).Items; len(got) != 0 {
		t.Fatalf("service history after forbidden use = %+v", got)
	}
	requireStatus(t, request(api, "POST", logs, `{"title":"Осмотр"}`, editor), 201)
}
