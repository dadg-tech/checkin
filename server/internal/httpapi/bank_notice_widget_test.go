package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type bankNoticeResponse struct {
	Created bool   `json:"created"`
	Ignored string `json:"ignored"`
	Draft   *struct {
		ID       int64  `json:"id"`
		Merchant string `json:"merchant"`
		Amount   int64  `json:"amountKopecks"`
		Category string `json:"category"`
		Status   string `json:"status"`
	} `json:"draft"`
	Message string `json:"message"`
}

func issueAutomationTokenFor(t *testing.T, api http.Handler, owner *http.Cookie, carID domain.CarID, scope string) string {
	t.Helper()
	body := fmt.Sprintf(`{"name":%q,"scope":%q}`, "Test "+scope, scope)
	path := fmt.Sprintf("%s/%d/automation-tokens", carsPath, carID)
	return response[issuedAutomationToken](t, request(api, "POST", path, body, owner), http.StatusCreated).Token
}

func TestBankNoticeHookDraftInboxDedupConfirmAndIsolation(t *testing.T) {
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	car2 := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая"}`, owner), http.StatusCreated).Car

	notice1 := issueAutomationTokenFor(t, api, owner, car1.ID, "notice")
	widget1 := issueAutomationTokenFor(t, api, owner, car1.ID, "widget")
	notice2 := issueAutomationTokenFor(t, api, owner, car2.ID, "notice")
	if _, err := garage.db.DB.ExecContext(t.Context(),
		`INSERT INTO car_inbound_emails (car_id, local_part, created_at, last_received_at) VALUES (?, 'chk-keep', ?, NULL)`,
		car1.ID, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}

	// Wrong-scope tokens are rejected on both new hooks.
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice", `{"text":"test"}`, widget1), http.StatusForbidden, "insufficient_scope", "")
	requireErrorCode(t, hookRequest(api, "GET", "/api/v1/hooks/widget-summary", "", notice1), http.StatusForbidden, "insufficient_scope", "")

	// Undated notice deduplicates even when the caller's fallback date changes.
	raw := "Покупка, карта *0000. 2350,40 RUB. TATNEFT. Доступно 9000,07 RUB"
	first := response[bankNoticeResponse](t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice", fmt.Sprintf(`{"text":%q}`, raw), notice1), http.StatusCreated)
	if !first.Created || first.Draft == nil || first.Draft.ID == 0 || first.Draft.Merchant != "Татнефть" || first.Draft.Amount != 235040 || first.Draft.Category != "fuel" {
		t.Fatalf("first bank notice response = %+v", first)
	}
	retry := response[bankNoticeResponse](t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice",
		fmt.Sprintf(`{"text":%q,"date":"2026-12-27"}`, raw), notice1), http.StatusOK)
	if retry.Created || retry.Draft == nil || retry.Draft.ID != first.Draft.ID {
		t.Fatalf("undated retry created a new draft: first=%+v retry=%+v", first, retry)
	}
	var aliasLocal string
	var aliasLastReceived int64
	if err := garage.db.DB.QueryRowContext(t.Context(),
		`SELECT local_part, COALESCE(last_received_at, -1) FROM car_inbound_emails WHERE car_id = ?`, car1.ID).
		Scan(&aliasLocal, &aliasLastReceived); err != nil {
		t.Fatal(err)
	}
	if aliasLocal != "chk-keep" || aliasLastReceived != -1 {
		t.Fatalf("bank notice touched email alias: local_part=%q last_received_at=%d", aliasLocal, aliasLastReceived)
	}

	// Drafts remain visible and actionable when inbound email forwarding is disabled.
	status := response[inboundStatus](t, request(api, "GET", fmt.Sprintf("%s/%d/inbound-email", carsPath, car1.ID), "", owner), http.StatusOK)
	if status.Available {
		t.Fatal("inbound email unexpectedly available in test config")
	}
	if len(status.PendingDrafts) != 1 || status.PendingDrafts[0].ID != first.Draft.ID {
		t.Fatalf("pending drafts while disabled = %+v", status.PendingDrafts)
	}

	// Cross-car drafts cannot be confirmed or dismissed through another car.
	car2Draft := response[bankNoticeResponse](t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice",
		`{"text":"Оплата СБП 870 ₽ FIT SERVICE"}`, notice2), http.StatusCreated)
	if car2Draft.Draft == nil || car2Draft.Draft.ID == 0 {
		t.Fatalf("car2 draft = %+v", car2Draft)
	}
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/inbound-email/drafts/%d/confirm", carsPath, car1.ID, car2Draft.Draft.ID), "", owner), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d/inbound-email/drafts/%d", carsPath, car1.ID, car2Draft.Draft.ID), "", owner), http.StatusNotFound)

	// Confirming a bank-notice draft writes the ledger expense through the inbox flow.
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/inbound-email/drafts/%d/confirm", carsPath, car1.ID, first.Draft.ID), "", owner), http.StatusCreated)
	var count int
	var amount int64
	var category string
	if err := garage.db.DB.QueryRowContext(t.Context(),
		`SELECT COUNT(*), COALESCE(SUM(amount_kopecks), 0), COALESCE(MAX(category), '') FROM expenses WHERE car_id = ?`, car1.ID).
		Scan(&count, &amount, &category); err != nil {
		t.Fatal(err)
	}
	if count != 1 || amount != 235040 || category != "fuel" {
		t.Fatalf("ledger after confirm = count %d amount %d category %q", count, amount, category)
	}

	// Dismissing another pending draft hides it without touching the ledger.
	third := response[bankNoticeResponse](t, hookRequest(api, "POST", "/api/v1/hooks/bank-notice",
		`{"text":"Покупка *0000: 1 100 RUR в AVTODOR Баланс: 18 196,96 RUR"}`, notice1), http.StatusCreated)
	if third.Draft == nil || third.Draft.ID == 0 {
		t.Fatalf("third draft = %+v", third)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d/inbound-email/drafts/%d", carsPath, car1.ID, third.Draft.ID), "", owner), http.StatusNoContent)
	after := response[inboundStatus](t, request(api, "GET", fmt.Sprintf("%s/%d/inbound-email", carsPath, car1.ID), "", owner), http.StatusOK)
	if len(after.PendingDrafts) != 0 {
		t.Fatalf("dismissed draft still pending: %+v", after.PendingDrafts)
	}
	if err := garage.db.DB.QueryRowContext(t.Context(),
		`SELECT COUNT(*) FROM expenses WHERE car_id = ?`, car1.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("dismiss changed ledger count = %d, err = %v", count, err)
	}
}

func TestWidgetSummaryRedactsPrivateCarData(t *testing.T) {
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	car2 := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая машина"}`, owner), http.StatusCreated).Car
	widget1 := issueAutomationTokenFor(t, api, owner, car1.ID, "widget")
	_ = car2

	const secretVIN = "XTA000SECRETVIN99"
	const secretPlate = "А777АА777"
	const secretNote = "СЕКРЕТНАЯ_ЗАМЕТКА_ОБСЛУЖИВАНИЯ"
	const secretPaymentNote = "СЕКРЕТНАЯ_ЗАМЕТКА_ПЛАТЕЖА"
	now := time.Now().UTC().Format(time.RFC3339)
	today := domain.Today()
	if _, err := garage.db.DB.ExecContext(t.Context(),
		`UPDATE cars SET name = ?, vin = ?, plate = ?, odometer_km = ?, odometer_updated_at = ? WHERE id = ?`,
		"Моя машина", secretVIN, secretPlate, 54321, today, car1.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `
		INSERT INTO maintenance_items (car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'service', 'Замена масла', ?, ?, 7, 500, ?, ?)`,
		car1.ID, secretNote, today, now, now); err != nil {
		t.Fatal(err)
	}
	dueLater := time.Now().AddDate(0, 0, 5).Format(time.DateOnly)
	if _, err := garage.db.DB.ExecContext(t.Context(), `
		INSERT INTO expense_templates (car_id, name, category, amount_kopecks, comment, recurrence_kind, recurrence_day, next_due_date, created_at, updated_at)
		VALUES (?, 'Стоянка', 'parking', 125000, ?, 'monthly', ?, ?, ?, ?)`,
		car1.ID, secretPaymentNote, time.Now().Day(), dueLater, now, now); err != nil {
		t.Fatal(err)
	}
	widget := hookRequest(api, "GET", "/api/v1/hooks/widget-summary", "", widget1)
	requireStatus(t, widget, http.StatusOK)
	body := widget.Body.String()
	for _, secret := range []string{secretVIN, secretPlate, secretNote, secretPaymentNote} {
		if strings.Contains(body, secret) {
			t.Fatalf("widget summary leaked %q: %s", secret, body)
		}
	}
	var summary struct {
		CarName           string `json:"carName"`
		OdometerKm        int64  `json:"odometerKm"`
		Month             string `json:"month"`
		MonthSpendKopecks int64  `json:"monthSpendKopecks"`
		Currency          string `json:"currency"`
		NextDue           *struct {
			Kind          string `json:"kind"`
			Title         string `json:"title"`
			Date          string `json:"date"`
			AmountKopecks int64  `json:"amountKopecks"`
		} `json:"nextDue"`
	}
	if err := json.Unmarshal(widget.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if summary.CarName != "Моя машина" || summary.OdometerKm != 54321 || summary.Month == "" || summary.Currency != "RUB" {
		t.Fatalf("widget summary = %+v", summary)
	}
	if summary.NextDue == nil || summary.NextDue.Kind != "maintenance" || summary.NextDue.Title != "Замена масла" || summary.NextDue.Date != today {
		t.Fatalf("widget nextDue = %+v", summary.NextDue)
	}
	if summary.MonthSpendKopecks != 0 {
		t.Fatalf("unexpected month spend: %d", summary.MonthSpendKopecks)
	}
}
func TestWidgetSummaryPaymentWinsAndRedactsPrivateComment(t *testing.T) {
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car := listCars(t, api, owner)[0]
	widget := issueAutomationTokenFor(t, api, owner, car.ID, "widget")

	const secretMaintenanceNote = "СЕКРЕТНАЯ_ЗАМЕТКА_ОБСЛУЖИВАНИЯ"
	const secretPaymentComment = "СЕКРЕТНЫЙ_КОММЕНТАРИЙ_ПЛАТЕЖА"
	now := time.Now().UTC().Format(time.RFC3339)
	maintenanceDue := time.Now().AddDate(0, 0, 5).Format(time.DateOnly)
	paymentDue := time.Now().AddDate(0, 0, 2).Format(time.DateOnly)
	if _, err := garage.db.DB.ExecContext(t.Context(), `
		INSERT INTO maintenance_items (car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'service', 'Замена масла', ?, ?, 7, 500, ?, ?)`,
		car.ID, secretMaintenanceNote, maintenanceDue, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `
		INSERT INTO expense_templates (car_id, name, category, amount_kopecks, comment, recurrence_kind, recurrence_day, next_due_date, created_at, updated_at)
		VALUES (?, 'Страховка', 'insurance', 450000, ?, 'yearly', ?, ?, ?, ?)`,
		car.ID, secretPaymentComment, time.Now().Day(), paymentDue, now, now); err != nil {
		t.Fatal(err)
	}
	rec := hookRequest(api, "GET", "/api/v1/hooks/widget-summary", "", widget)
	requireStatus(t, rec, http.StatusOK)
	body := rec.Body.String()
	for _, secret := range []string{secretMaintenanceNote, secretPaymentComment} {
		if strings.Contains(body, secret) {
			t.Fatalf("widget summary leaked %q: %s", secret, body)
		}
	}
	var summary struct {
		NextDue *struct {
			Kind          string `json:"kind"`
			Title         string `json:"title"`
			Date          string `json:"date"`
			AmountKopecks int64  `json:"amountKopecks"`
		} `json:"nextDue"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if summary.NextDue == nil || summary.NextDue.Kind != "payment" || summary.NextDue.Title != "Страховка" ||
		summary.NextDue.Date != paymentDue || summary.NextDue.AmountKopecks != 450000 {
		t.Fatalf("payment nextDue = %+v", summary.NextDue)
	}
}
func TestWidgetSummaryOverdueMileageMaintenanceBeatsFuturePayment(t *testing.T) {
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car := listCars(t, api, owner)[0]
	widget := issueAutomationTokenFor(t, api, owner, car.ID, "widget")

	const secretMaintenanceNote = "СЕКРЕТНАЯ_ЗАМЕТКА_ПРОСРОЧЕННОГО_ТО"
	const secretPaymentComment = "СЕКРЕТНЫЙ_КОММЕНТАРИЙ_БУДУЩЕГО_ПЛАТЕЖА"
	now := time.Now().UTC().Format(time.RFC3339)
	oldUpdate := time.Now().AddDate(-1, 0, 0).Format(time.DateOnly)
	if _, err := garage.db.DB.ExecContext(t.Context(),
		`UPDATE cars SET odometer_km = ?, odometer_updated_at = ? WHERE id = ?`, 90000, oldUpdate, car.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `
		INSERT INTO maintenance_items (car_id, kind, title, notes, due_odometer_km, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'service', 'Замена масла', ?, 85000, 0, 500, ?, ?)`,
		car.ID, secretMaintenanceNote, now, now); err != nil {
		t.Fatal(err)
	}
	futurePayment := time.Now().AddDate(0, 0, 90).Format(time.DateOnly)
	if _, err := garage.db.DB.ExecContext(t.Context(), `
		INSERT INTO expense_templates (car_id, name, category, amount_kopecks, comment, recurrence_kind, recurrence_day, next_due_date, created_at, updated_at)
		VALUES (?, 'Страховка', 'insurance', 450000, ?, 'yearly', ?, ?, ?, ?)`,
		car.ID, secretPaymentComment, time.Now().Day(), futurePayment, now, now); err != nil {
		t.Fatal(err)
	}
	rec := hookRequest(api, "GET", "/api/v1/hooks/widget-summary", "", widget)
	requireStatus(t, rec, http.StatusOK)
	body := rec.Body.String()
	for _, secret := range []string{secretMaintenanceNote, secretPaymentComment} {
		if strings.Contains(body, secret) {
			t.Fatalf("widget summary leaked %q: %s", secret, body)
		}
	}
	var summary struct {
		NextDue *struct {
			Kind       string `json:"kind"`
			Title      string `json:"title"`
			Date       string `json:"date"`
			OdometerKm int64  `json:"odometerKm"`
		} `json:"nextDue"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if summary.NextDue == nil || summary.NextDue.Kind != "maintenance" || summary.NextDue.Title != "Замена масла" ||
		summary.NextDue.OdometerKm != 85000 || summary.NextDue.Date != "" {
		t.Fatalf("overdue mileage nextDue = %+v", summary.NextDue)
	}
}
