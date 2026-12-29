package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

type inboundNotifierStub struct {
	mu            sync.Mutex
	calls         []inboundNotice
	confirmations []inboundConfirmation
	fail          bool
}

type inboundNotice struct {
	chatID int64
	carID  domain.CarID
	name   string
	draft  store.InboundEmailDraft
}

type inboundConfirmation struct {
	chatID int64
	carID  domain.CarID
	name   string
	code   string
}

func (n *inboundNotifierStub) NotifyInboundEmailDraft(_ context.Context, chatID int64, carID domain.CarID, carName string, draft store.InboundEmailDraft) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.calls = append(n.calls, inboundNotice{chatID, carID, carName, draft})
	return nil
}

func (n *inboundNotifierStub) NotifyInboundEmailConfirmation(_ context.Context, chatID int64, carID domain.CarID, carName, code string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.confirmations = append(n.confirmations, inboundConfirmation{chatID, carID, carName, code})
	return nil
}

func (n *inboundNotifierStub) count() int {
	n.mu.Lock()
	defer n.mu.Unlock()
	return len(n.calls)
}

func openInboundGarage(t *testing.T, notifier httpapi.InboundEmailNotifier) (fixture, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	identity := auth.New(db, auth.Config{DevBypass: true})
	closeOnce := sync.OnceFunc(func() {
		identity.Close()
		_ = db.Close()
	})
	t.Cleanup(closeOnce)
	handler := httpapi.New(db, identity, httpapi.Config{
		DataDir:              dir,
		InboundEmailDomain:   "in.example.test",
		InboundEmailSecret:   "hook-secret",
		InboundEmailNotifier: notifier,
	})
	return fixture{db: db, handler: handler, close: closeOnce}, db
}

type inboundStatus struct {
	Available      bool               `json:"available"`
	Address        string             `json:"address"`
	LastReceivedAt *string            `json:"lastReceivedAt"`
	PendingDrafts  []inboundDraftView `json:"pendingDrafts"`
}

type inboundDraftView struct {
	ID               int64                     `json:"id"`
	Date             string                    `json:"date"`
	AmountKopecks    int64                     `json:"amountKopecks"`
	Category         domain.Category           `json:"category"`
	Merchant         string                    `json:"merchant"`
	Liters           *float64                  `json:"liters"`
	Comment          string                    `json:"comment"`
	SourceLabel      string                    `json:"sourceLabel"`
	Status           string                    `json:"status"`
	Source           string                    `json:"source"`
	CandidateMatches []store.InboundDraftMatch `json:"candidateMatches"`
}

type inboundAddress struct {
	Address   string `json:"address"`
	CreatedAt string `json:"createdAt"`
}

type inboundIngest struct {
	Created bool              `json:"created"`
	Draft   *inboundDraftView `json:"draft"`
	Ignored string            `json:"ignored"`
}

func TestInboundEmailLifecycleWebhookAndDrafts(t *testing.T) {
	t.Parallel()
	notifier := &inboundNotifierStub{}
	garage, _ := openInboundGarage(t, notifier)
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	base := carPath(car.ID) + "/inbound-email"

	requireStatus(t, request(api, "GET", base, "", nil), http.StatusUnauthorized)
	initial := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if !initial.Available || initial.Address != "" || initial.LastReceivedAt != nil || len(initial.PendingDrafts) != 0 {
		t.Fatalf("initial status = %+v", initial)
	}

	created := response[inboundAddress](t, request(api, "POST", base, `{}`, owner), http.StatusCreated)
	if !strings.HasPrefix(created.Address, "chk-") || !strings.HasSuffix(created.Address, "@in.example.test") || created.CreatedAt == "" {
		t.Fatalf("created address = %+v", created)
	}
	status := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if !status.Available || status.Address != created.Address {
		t.Fatalf("status after issue = %+v", status)
	}

	rotated := response[inboundAddress](t, request(api, "POST", base, `{}`, owner), http.StatusCreated)
	if rotated.Address == created.Address {
		t.Fatal("rotation reused the old address")
	}

	webhook := func(address, messageID, text string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"to":%q,"from":"noreply@platformaofd.ru","subject":"Чек","messageId":%q,"text":%q}`,
			address, messageID, text)
		r := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json; charset=utf-8")
		r.Header.Set("Authorization", "Bearer hook-secret")
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}

	requireStatus(t, webhook(created.Address, "old", "Сумма: 100 ₽"), http.StatusNotFound)
	requireErrorCode(t, webhook("x@evil.test", "evil", "Сумма: 100 ₽"), http.StatusBadRequest, "validation_error", "to")
	requireErrorCode(t, webhook("chk-no-domain", "evil", "Сумма: 100 ₽"), http.StatusBadRequest, "validation_error", "to")
	receiptText := "Платформа ОФД\nДата: 15.12.2026\nАЗС Лукойл\nАИ-95 42,5 л\nСумма: 2 550,50 ₽"
	first := response[inboundIngest](t, webhook("Получатель <"+strings.ToUpper(rotated.Address)+">", "msg-1", receiptText), http.StatusCreated)
	if !first.Created || first.Draft == nil || first.Draft.ID <= 0 || first.Draft.Date != "2026-12-15" ||
		first.Draft.AmountKopecks != 255050 || first.Draft.Category != domain.Fuel ||
		first.Draft.Liters == nil || *first.Draft.Liters != 42.5 || first.Draft.Status != "pending" {
		t.Fatalf("first ingest = %+v", first)
	}
	if notifier.count() != 1 || notifier.calls[0].chatID != ownerID || notifier.calls[0].carID != car.ID {
		t.Fatalf("notification calls = %+v", notifier.calls)
	}
	replay := response[inboundIngest](t, webhook(rotated.Address, "msg-1", receiptText), http.StatusOK)
	if replay.Created || replay.Draft == nil || replay.Draft.ID != first.Draft.ID || notifier.count() != 1 {
		t.Fatalf("replay ingest = %+v, calls = %d", replay, notifier.count())
	}
	ignored := response[inboundIngest](t, webhook(rotated.Address, "msg-usd", "Total: 10 USD"), http.StatusOK)
	if ignored.Created || ignored.Ignored != "foreign_currency" || ignored.Draft != nil {
		t.Fatalf("foreign currency ingest = %+v", ignored)
	}
	ignored = response[inboundIngest](t, webhook(rotated.Address, "msg-junk", "Скидки только сегодня"), http.StatusOK)
	if ignored.Created || ignored.Ignored != "no_amount" {
		t.Fatalf("junk ingest = %+v", ignored)
	}
	refund := response[inboundIngest](t, webhook(rotated.Address, "msg-refund", "Возврат прихода\nСумма: 2 550,50 ₽"), http.StatusOK)
	if refund.Created || refund.Ignored != "refund" {
		t.Fatalf("refund ingest = %+v", refund)
	}
	negative := response[inboundIngest](t, webhook(rotated.Address, "msg-negative", "Итого: -1 000,00 ₽"), http.StatusOK)
	if negative.Created || negative.Ignored != "refund" {
		t.Fatalf("negative ingest = %+v", negative)
	}
	canadian := response[inboundIngest](t, webhook(rotated.Address, "msg-cad", "Total: 25.50 CAD"), http.StatusOK)
	if canadian.Created || canadian.Ignored != "foreign_currency" {
		t.Fatalf("CAD ingest = %+v", canadian)
	}

	// Authentication and transport guards.
	noAuth := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email", strings.NewReader(`{"to":"x@y"}`))
	noAuthW := httptest.NewRecorder()
	api.ServeHTTP(noAuthW, noAuth)
	requireErrorCode(t, noAuthW, http.StatusUnauthorized, "unauthorized", "")
	wrong := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email", strings.NewReader(`{"to":"x@y"}`))
	wrong.Header.Set("Authorization", "Bearer wrong")
	wrongW := httptest.NewRecorder()
	api.ServeHTTP(wrongW, wrong)
	requireErrorCode(t, wrongW, http.StatusUnauthorized, "unauthorized", "")
	origin := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email", strings.NewReader(`{"to":"x@y"}`))
	origin.Header.Set("Authorization", "Bearer hook-secret")
	origin.Header.Set("Origin", "https://other.example")
	originW := httptest.NewRecorder()
	api.ServeHTTP(originW, origin)
	requireErrorCode(t, originW, http.StatusForbidden, "forbidden_origin", "")
	plainHTTP := httptest.NewRequest("POST", "/api/v1/hooks/inbound-email", strings.NewReader(`{"to":"x@y"}`))
	plainHTTP.Header.Set("Authorization", "Bearer hook-secret")
	plainHTTPW := httptest.NewRecorder()
	api.ServeHTTP(plainHTTPW, plainHTTP)
	requireErrorCode(t, plainHTTPW, http.StatusForbidden, "tls_required", "")
	large := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email",
		strings.NewReader(`{"to":"`+rotated.Address+`","text":"`+strings.Repeat("a", 300<<10)+`"}`))
	large.Header.Set("Content-Type", "application/json")
	large.Header.Set("Authorization", "Bearer hook-secret")
	largeW := httptest.NewRecorder()
	api.ServeHTTP(largeW, large)
	requireErrorCode(t, largeW, http.StatusRequestEntityTooLarge, "body_too_large", "")

	after := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if len(after.PendingDrafts) != 1 || after.PendingDrafts[0].ID != first.Draft.ID || after.LastReceivedAt == nil {
		t.Fatalf("status after ingest = %+v", after)
	}
	confirmPath := base + "/drafts/" + fmt.Sprint(first.Draft.ID) + "/confirm"
	savedResp := request(api, "POST", confirmPath, `{}`, owner)
	saved := response[expenseTest](t, savedResp, http.StatusCreated)
	if saved.Category != domain.Fuel || saved.AmountKopecks != 255050 || saved.Date != "2026-12-15" ||
		saved.Liters == nil || *saved.Liters != 42.5 || saved.TankStatus != domain.TankUnknown || saved.IsFullTank {
		t.Fatalf("confirmed expense = %+v", saved)
	}
	replayExpense := response[expenseTest](t, request(api, "POST", confirmPath, `{}`, owner), http.StatusOK)
	if replayExpense.ID != saved.ID {
		t.Fatalf("confirm replay = %+v, want id %d", replayExpense, saved.ID)
	}
	expenses := response[expenseTestList](t, request(api, "GET", carPath(car.ID)+"/expenses", "", owner), http.StatusOK)
	if len(expenses.Items) != 1 || expenses.Items[0].ID != saved.ID {
		t.Fatalf("expenses after confirm = %+v", expenses.Items)
	}
	empty := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if len(empty.PendingDrafts) != 0 {
		t.Fatalf("pending after confirm = %+v", empty.PendingDrafts)
	}

	second := response[inboundIngest](t, webhook(rotated.Address, "msg-2", "AutoDoc\nТакском\nОплачено 4 320 ₽\nДата 14.12.2026"), http.StatusCreated)
	draftPath := base + "/drafts/" + fmt.Sprint(second.Draft.ID)
	requireStatus(t, request(api, "DELETE", draftPath, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", draftPath, "", owner), http.StatusNoContent)
	requireErrorCode(t, request(api, "POST", draftPath+"/confirm", `{}`, owner), http.StatusConflict, "draft_closed", "")
	requireErrorCode(t, request(api, "DELETE", base+"/drafts/999999", "", owner), http.StatusNotFound, "not_found", "")

	// Archiving revokes the alias and clears pending drafts permanently.
	pendingBeforeArchive := response[inboundIngest](t, webhook(rotated.Address, "msg-3", receiptText), http.StatusCreated)
	if !pendingBeforeArchive.Created {
		t.Fatalf("draft before archive = %+v", pendingBeforeArchive)
	}
	requireStatus(t, request(api, "POST", carPath(car.ID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, webhook(rotated.Address, "msg-4", receiptText), http.StatusNotFound)
	requireStatus(t, request(api, "POST", carPath(car.ID)+"/unarchive", "", owner), http.StatusNoContent)
	archivedStatus := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if archivedStatus.Address != "" || len(archivedStatus.PendingDrafts) != 0 {
		t.Fatalf("unarchive restored revoked address or drafts: %+v", archivedStatus)
	}
}

func postInboundWebhook(api http.Handler, to, from, subject, messageID, text, html string) *httptest.ResponseRecorder {
	body := fmt.Sprintf(`{"to":%q,"from":%q,"subject":%q,"messageId":%q,"text":%q,"html":%q}`,
		to, from, subject, messageID, text, html)
	r := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json; charset=utf-8")
	r.Header.Set("Authorization", "Bearer hook-secret")
	w := httptest.NewRecorder()
	api.ServeHTTP(w, r)
	return w
}

func TestInboundEmailDedupWithoutMessageID(t *testing.T) {
	t.Parallel()
	notifier := &inboundNotifierStub{}
	garage, _ := openInboundGarage(t, notifier)
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	created := response[inboundAddress](t, request(api, "POST", carPath(car.ID)+"/inbound-email", `{}`, owner), http.StatusCreated)
	bodyA := "Продавец: Мойка Люкс\nДата: 15.12.2026\nМойка комплексная\nПозиция: A\nСумма: 1 000 ₽"
	bodyB := "Продавец: Мойка Люкс\nДата: 15.12.2026\nМойка комплексная\nПозиция: B\nСумма: 1 000 ₽"
	first := response[inboundIngest](t, postInboundWebhook(api, created.Address, "noreply@ofd.test", "Чек", "", bodyA, ""), http.StatusCreated)
	replay := response[inboundIngest](t, postInboundWebhook(api, created.Address, "noreply@ofd.test", "Чек", "", bodyA, ""), http.StatusOK)
	if first.Draft == nil || replay.Created || replay.Draft == nil || replay.Draft.ID != first.Draft.ID {
		t.Fatalf("replay without messageId = %+v, first = %+v", replay, first)
	}
	second := response[inboundIngest](t, postInboundWebhook(api, created.Address, "noreply@ofd.test", "Чек", "", bodyB, ""), http.StatusCreated)
	if second.Draft == nil || second.Draft.ID == first.Draft.ID || notifier.count() != 2 {
		t.Fatalf("distinct receipt collapsed = %+v, first = %+v, calls = %d", second, first, notifier.count())
	}
}

func TestInboundEmailGmailForwardingConfirmation(t *testing.T) {
	t.Parallel()
	notifier := &inboundNotifierStub{}
	garage, _ := openInboundGarage(t, notifier)
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	base := carPath(car.ID) + "/inbound-email"
	created := response[inboundAddress](t, request(api, "POST", base, `{}`, owner), http.StatusCreated)
	html := `<html><body><script>alert(1)</script><p>Gmail Forwarding Confirmation</p><p>Confirmation code: 123456789</p></body></html>`
	result := response[inboundIngest](t, postInboundWebhook(api,
		created.Address, "Gmail Team <forwarding-noreply@google.com>",
		"Gmail Forwarding Confirmation - Receive Mail from noreply@ofd.test", "", "", html), http.StatusOK)
	if result.Created || result.Ignored != "forwarding_confirmation" || result.Draft != nil {
		t.Fatalf("confirmation ingest = %+v", result)
	}
	if len(notifier.confirmations) != 1 || notifier.confirmations[0].code != "123456789" ||
		notifier.confirmations[0].chatID != ownerID || notifier.confirmations[0].carID != car.ID {
		t.Fatalf("confirmation notifications = %+v", notifier.confirmations)
	}
	if notifier.count() != 0 {
		t.Fatalf("confirmation created draft notifications: %+v", notifier.calls)
	}
	status := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if status.LastReceivedAt != nil || len(status.PendingDrafts) != 0 {
		t.Fatalf("confirmation changed alias/drafts: %+v", status)
	}
	second := response[inboundIngest](t, postInboundWebhook(api,
		created.Address, "mail-noreply@google.com", "Подтверждение пересылки",
		"", "Код подтверждения: 987654", ""), http.StatusOK)
	if second.Ignored != "forwarding_confirmation" || len(notifier.confirmations) != 2 ||
		notifier.confirmations[1].code != "987654" {
		t.Fatalf("second confirmation = %+v, notifications = %+v", second, notifier.confirmations)
	}
}

func TestInboundEmailPermissionsAndReadOnly(t *testing.T) {
	t.Parallel()
	notifier := &inboundNotifierStub{}
	garage, _ := openInboundGarage(t, notifier)
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	base := carPath(car.ID) + "/inbound-email"

	requireStatus(t, request(api, "POST", base, `{}`, owner), http.StatusCreated)
	grantCarEditor(t, fixture{db: garage.db}, car.ID, ownerID, ownerID+1)
	editor := loginAs(t, api, ownerID+1)
	requireErrorCode(t, request(api, "GET", base, "", editor), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "POST", base, `{}`, editor), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "DELETE", base, "", editor), http.StatusForbidden, "forbidden", "")

	// Read-only owner may read and revoke the address but cannot issue one.
	requireStatus(t, request(api, "DELETE", base, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", base, `{}`, owner), http.StatusCreated)
	if _, err := garage.db.DB.Exec(`DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	readStatus := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if !readStatus.Available || readStatus.Address == "" {
		t.Fatalf("read-only status = %+v", readStatus)
	}
	requireErrorCode(t, request(api, "POST", base, `{}`, owner), http.StatusForbidden, "READ_ONLY", "")
	requireStatus(t, request(api, "DELETE", base, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", base, "", owner), http.StatusNoContent)
	after := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK)
	if after.Address != "" {
		t.Fatalf("address remained after read-only revoke: %+v", after)
	}
}

func TestInboundEmailDisabledAndGuards(t *testing.T) {
	t.Parallel()
	disabled := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, disabled.handler)
	car := listCars(t, disabled.handler, cookie)[0]
	base := carPath(car.ID) + "/inbound-email"
	status := response[inboundStatus](t, request(disabled.handler, "GET", base, "", cookie), http.StatusOK)
	if status.Available || status.Address != "" || status.PendingDrafts == nil || len(status.PendingDrafts) != 0 {
		t.Fatalf("disabled status = %+v", status)
	}
	requireErrorCode(t, request(disabled.handler, "POST", base, `{}`, cookie), http.StatusServiceUnavailable, "inbound_email_disabled", "")
	req := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/inbound-email", strings.NewReader(`{"to":"chk-x@in.example.test"}`))
	req.Header.Set("Authorization", "Bearer hook-secret")
	w := httptest.NewRecorder()
	disabled.handler.ServeHTTP(w, req)
	requireErrorCode(t, w, http.StatusServiceUnavailable, "inbound_email_disabled", "")
}

type expenseTest struct {
	ID            int64             `json:"id"`
	Date          string            `json:"date"`
	Category      domain.Category   `json:"category"`
	AmountKopecks int64             `json:"amountKopecks"`
	Liters        *float64          `json:"liters"`
	IsFullTank    bool              `json:"isFullTank"`
	TankStatus    domain.TankStatus `json:"tankStatus"`
	Comment       string            `json:"comment"`
}

type expenseTestList struct {
	Items []expenseTest `json:"items"`
}

func TestEditedInboundDraftSaveLinksExpenseAndReplays(t *testing.T) {
	t.Parallel()
	garage, _ := openInboundGarage(t, nil)
	api := garage.handler
	cookie := devLogin(t, api)
	car := carPath(listCars(t, api, cookie)[0].ID)
	inbound := car + "/inbound-email"
	address := response[inboundAddress](t, request(api, "POST", inbound, "{}", cookie), http.StatusCreated)
	receipt := "Платформа ОФД\nДата: 15.12.2026\nАЗС Лукойл\nАИ-95 42,5 л\nСумма: 2 550,50 ₽"
	newDraft := func(messageID string) *inboundDraftView {
		return response[inboundIngest](t,
			postInboundWebhook(api, address.Address, "noreply@platformaofd.ru", "Чек", messageID, receipt, ""),
			http.StatusCreated).Draft
	}
	draft := newDraft("edited-inbound")
	expenseBody := func(id int64) string {
		return fmt.Sprintf(`{"inboundDraftId":%d,"category":"fuel","amountKopecks":258000,"date":"2026-12-15","liters":43,"isFullTank":false}`, id)
	}
	save := func(draftID int64, key string) *httptest.ResponseRecorder {
		return request(api, "POST", car+"/expenses", expenseBody(draftID), cookie, "Idempotency-Key", key)
	}

	saved := response[testExpense](t, save(draft.ID, "edit"), http.StatusCreated)
	replayed := response[testExpense](t, save(draft.ID, "edit"), http.StatusOK)
	if saved.Amount != 258000 || saved.IsFullTank || replayed.ID != saved.ID {
		t.Fatalf("saved = %+v, replayed = %+v", saved, replayed)
	}
	confirm := func(id int64) *httptest.ResponseRecorder {
		return request(api, "POST", fmt.Sprintf("%s/drafts/%d/confirm", inbound, id), "{}", cookie)
	}
	linked := response[testExpense](t, confirm(draft.ID), http.StatusOK)
	if linked.ID != saved.ID {
		t.Fatalf("linked expense = %d, want %d", linked.ID, saved.ID)
	}
	requireErrorCode(t, save(draft.ID, "new-key"), http.StatusConflict, "inbound_draft_closed", "inboundDraftId")

	draft = newDraft("already-confirmed")
	requireStatus(t, confirm(draft.ID), http.StatusCreated)
	requireErrorCode(t, save(draft.ID, "too-late"), http.StatusConflict, "inbound_draft_closed", "inboundDraftId")
	requireErrorCode(t, save(draft.ID, "edit"), http.StatusBadRequest, "validation_error", "Idempotency-Key")
	expenses := response[expensesList](t, request(api, "GET", car+"/expenses", "", cookie), http.StatusOK)
	if len(expenses.Items) != 2 {
		t.Fatalf("expense count = %d, want 2", len(expenses.Items))
	}
}

func TestInboundEmailReviewCandidatesBatchAndUndo(t *testing.T) {
	t.Parallel()
	garage, db := openInboundGarage(t, nil)
	api := garage.handler
	owner := devLogin(t, api)
	if err := db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID)
	base := path + "/inbound-email"
	other := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая"}`, owner), http.StatusCreated).Car
	save := func(id domain.CarID, date, merchant string, amount int64) int64 {
		body := fmt.Sprintf(`{"date":%q,"comment":%q,"amountKopecks":%d,"category":"wash"}`, date, merchant, amount)
		return response[testExpense](t, request(api, "POST", carPath(id)+"/expenses", body, owner), http.StatusCreated).ID
	}
	match := save(carID, "2026-10-29", "Мойка Сфера", 40000)
	samePrice := save(carID, "2026-11-04", "Другая мойка", 40000)
	save(carID, "2026-11-05", "Мойка Сфера", 40000)
	save(carID, "2026-11-01", "Мойка Сфера", 39999)
	foreign := save(other.ID, "2026-11-01", "Мойка Сфера", 40000)
	user, err := db.UserByTelegram(t.Context(), ownerID)
	if err != nil {
		t.Fatal(err)
	}
	scope := domain.CarScope{CarID: carID, UserID: user.ID, ActorID: user.ID}
	const alias = "chk-review"
	now := time.Now()
	if _, err := db.IssueInboundEmailAlias(t.Context(), scope, alias, now); err != nil {
		t.Fatal(err)
	}
	input := store.InboundEmailDraftInput{
		CarID: carID, UserID: user.ID, LocalPart: alias, Fingerprint: "review-email", Date: "2026-11-01",
		AmountKopecks: 40000, Merchant: "Сфера", Category: domain.Wash, SourceLabel: "ОФД",
	}
	mail, _, err := db.CreateInboundEmailDraft(t.Context(), input, now)
	if err != nil {
		t.Fatal(err)
	}
	input.AmountKopecks, input.Fingerprint, input.SourceLabel = 50000, "review-bank", store.BankNoticeSourceLabel
	notice, _, err := db.CreateBankNoticeDraft(t.Context(), input, now)
	if err != nil {
		t.Fatal(err)
	}
	drafts := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK).PendingDrafts
	if len(drafts) != 2 || drafts[0].Source != "bank_notice" || drafts[1].Source != "email" || len(drafts[0].CandidateMatches) != 0 {
		t.Fatalf("unexpected drafts: %+v", drafts)
	}
	candidates := drafts[1].CandidateMatches
	if len(candidates) != 2 || candidates[0].ExpenseID != samePrice || candidates[1].ExpenseID != match ||
		candidates[0].MerchantMatch || !candidates[1].MerchantMatch || !candidates[0].Ambiguous || !candidates[1].Ambiguous {
		t.Fatalf("unexpected candidates: %+v", candidates)
	}
	draftPath := func(id int64) string { return fmt.Sprintf("%s/drafts/%d", base, id) }
	requireErrorCode(t, request(api, "POST", draftPath(mail.ID)+"/confirm",
		fmt.Sprintf(`{"linkExpenseId":%d}`, foreign), owner), http.StatusBadRequest, "validation_error", "linkExpenseId")
	requireErrorCode(t, request(api, "POST", draftPath(notice.ID)+"/confirm",
		`{"category":"unknown"}`, owner), http.StatusBadRequest, "validation_error", "category")
	requireErrorCode(t, request(api, "POST", draftPath(notice.ID)+"/confirm",
		`{"odometerKm":0}`, owner), http.StatusBadRequest, "validation_error", "odometerKm")
	for _, edit := range []string{`{"amountKopecks":40001}`, `{"amountKopecks":40000,"date":"2026-11-05"}`} {
		requireStatus(t, request(api, "PATCH", fmt.Sprintf("%s/expenses/%d", path, samePrice), edit, owner), http.StatusOK)
		requireErrorCode(t, request(api, "POST", draftPath(mail.ID)+"/confirm",
			fmt.Sprintf(`{"linkExpenseId":%d}`, samePrice), owner), http.StatusBadRequest, "validation_error", "linkExpenseId")
	}
	stillPending := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK).PendingDrafts
	if len(stillPending) != 2 || stillPending[1].ID != mail.ID {
		t.Fatalf("stale link closed draft: %+v", stillPending)
	}
	type confirmedExpense struct {
		testExpense
		ConfirmationID string
	}
	type batchResponse struct {
		Results []struct {
			DraftID        int64
			Status         string
			Expense        testExpense
			ConfirmationID string
			Error          *struct{ Code string }
		}
	}
	batchPath := base + "/confirm-drafts"
	body := fmt.Sprintf(`{"items":[{"draftId":%d,"linkExpenseId":%d},{"draftId":-1},{"draftId":%d,"category":"service","odometerKm":85000}]}`, mail.ID, match, notice.ID)
	batch := response[batchResponse](t, request(api, "POST", batchPath, body, owner), http.StatusOK)
	if len(batch.Results) != 3 ||
		batch.Results[0].Status != "linked" || batch.Results[0].Expense.ID != match ||
		batch.Results[1].Status != "error" || batch.Results[1].Error == nil || batch.Results[1].Error.Code != "validation_error" ||
		batch.Results[2].Status != "created" || batch.Results[2].Expense.Category != domain.Service ||
		batch.Results[2].Expense.OdometerKm == nil || *batch.Results[2].Expense.OdometerKm != 85000 {
		t.Fatalf("unexpected batch: %+v", batch.Results)
	}
	for i, id := range []int64{mail.ID, notice.ID} {
		saved := response[confirmedExpense](t, request(api, "POST", draftPath(id)+"/confirm", "", owner), http.StatusOK)
		if saved.ID != batch.Results[2*i].Expense.ID || len(saved.ConfirmationID) != 32 || saved.ConfirmationID != batch.Results[2*i].ConfirmationID {
			t.Fatalf("confirmation replay changed expense: %+v", saved)
		}
		requireStatus(t, request(api, "POST", draftPath(id)+"/undo", fmt.Sprintf(`{"confirmationId":%q}`, saved.ConfirmationID), owner), http.StatusNoContent)
	}
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/expenses/%d", path, match), "", owner), http.StatusOK)
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/expenses/%d", path, batch.Results[2].Expense.ID), "", owner), http.StatusNotFound)
	after := response[inboundStatus](t, request(api, "GET", base, "", owner), http.StatusOK).PendingDrafts
	if len(after) != 2 || after[0].Category != domain.Wash || after[1].SourceLabel != "ОФД" {
		t.Fatalf("undo did not reopen original drafts: %+v", after)
	}
	var km int64
	if err := db.DB.QueryRowContext(t.Context(), "SELECT odometer_km FROM cars WHERE id = ?", carID).Scan(&km); err != nil || km != 0 {
		t.Fatalf("undo left car mileage at %d: %v", km, err)
	}
	// A second tab confirms after Undo, then the first tab retries using its old token.
	confirmPath, undoPath := draftPath(notice.ID)+"/confirm", draftPath(notice.ID)+"/undo"
	fresh := response[confirmedExpense](t, request(api, "POST", confirmPath, `{"odometerKm":86000}`, owner), http.StatusCreated)
	if len(fresh.ConfirmationID) != 32 || fresh.ConfirmationID == batch.Results[2].ConfirmationID {
		t.Fatalf("new confirmation reused old ID: %+v", fresh)
	}
	for _, body := range []string{"", `{}`, `{"confirmationId":""}`,
		fmt.Sprintf(`{"confirmationId":%q}`, batch.Results[2].ConfirmationID)} {
		requireErrorCode(t, request(api, "POST", undoPath, body, owner), http.StatusConflict, "draft_undo_unavailable", "")
	}
	kept := response[testExpense](t, request(api, "GET", fmt.Sprintf("%s/expenses/%d", path, fresh.ID), "", owner), http.StatusOK)
	replay := response[confirmedExpense](t, request(api, "POST", confirmPath, "", owner), http.StatusOK)
	if kept.OdometerKm == nil || *kept.OdometerKm != 86000 || replay.ConfirmationID != fresh.ConfirmationID {
		t.Fatalf("stale Undo changed the current confirmation or expense: %+v %+v", replay, kept)
	}
	if err := db.DB.QueryRowContext(t.Context(), "SELECT odometer_km FROM cars WHERE id = ?", carID).Scan(&km); err != nil || km != 86000 {
		t.Fatalf("stale Undo changed car mileage to %d: %v", km, err)
	}
}
