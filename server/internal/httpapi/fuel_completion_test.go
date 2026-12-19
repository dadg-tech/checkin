package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func completionPatch(e domain.Expense, reconciled bool, fields string) string {
	return fmt.Sprintf(`{"fuelCompletion":{"month":"2026-12","updatedAt":%q,"reconciled":%t},%s}`, e.UpdatedAt, reconciled, fields)
}

func TestFuelCompletionUpdatesPaidExpense(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const car = "/api/v1/cars/1"
	const expenses = car + "/expenses"
	const summary = car + "/summary?month=2026-12"
	history := func() domain.FuelHistory {
		return response[domain.FuelHistory](t, request(api, "GET", car+"/analytics/fuel?month=2026-12", "", cookie), 200)
	}
	for _, input := range []string{
		`{"date":"2026-12-01","category":"fuel","amountKopecks":210000,"odometerKm":83720,"liters":35}`,
		`{"date":"2026-12-07","category":"fuel","amountKopecks":240000,"odometerKm":84220,"liters":35}`,
	} {
		requireStatus(t, request(api, "POST", expenses, input, cookie), 201)
	}
	paid := response[testExpense](t, request(api, "POST", expenses,
		`{"date":"2026-12-12","category":"fuel","amountKopecks":252000,"comment":"АИ-95","source":"photo"}`, cookie), 201)
	path := fmt.Sprintf("%s/%d", expenses, paid.ID)
	h := history()
	c := h.Completion
	if c == nil || c.ID != paid.ID || c.AfterKm != 84220 || c.Missing != "both" || c.Reconciled || c.Comment != "АИ-95" ||
		len(h.Consumption) != 3 || h.Consumption[1].StartDate != "2026-12-01" || *h.Consumption[1].LitersPer100Km != 7 ||
		h.Consumption[2].StartDate != "" || h.Consumption[2].LitersPer100Km != nil {
		t.Fatalf("unexpected basis or completion: %+v, %+v", h, c)
	}
	for _, fields := range []string{`"odometerKm":84220`, `"odometerKm":84219`, `"odometerKm":10000000`,
		`"amountKopecks":1`, `"date":"2026-12-13"`, `"category":"wash"`} {
		requireStatus(t, request(api, "PATCH", path, completionPatch(paid.Expense, false, fields), cookie), 400)
	}
	requireSummary(t, request(api, "GET", summary, "", cookie), 702000, 3, 3, 70)
	body := completionPatch(paid.Expense, false, `"odometerKm":84720,"liters":40`)
	saved := response[testExpense](t, request(api, "PATCH", path, body, cookie), 200)
	retry := response[testExpense](t, request(api, "PATCH", path, body, cookie), 200)
	if saved.ID != paid.ID || saved.Date != paid.Date || saved.Amount != paid.Amount || saved.Source != paid.Source ||
		saved.Comment != paid.Comment || saved.UpdatedAt != retry.UpdatedAt || *saved.Liters != 40 || *saved.OdometerKm != 84720 {
		t.Fatalf("payment changed on save or retry: %+v, %+v", saved, retry)
	}
	requireSummary(t, request(api, "GET", summary, "", cookie), 702000, 3, 3, 110)
	h = history()
	last := h.Consumption[len(h.Consumption)-1]
	if h.Completion != nil || last.StartDate != "2026-12-07" || last.Date != "2026-12-12" || *last.LitersPer100Km != 8 ||
		len(h.Prices) != 3 || h.Prices[2].PricePerLiterKopecks.Int64() != 6300 {
		t.Fatalf("incorrect recalculation: %+v", h)
	}
	got := response[testCar](t, request(api, "GET", car, "", cookie), 200)
	if got.OdometerKm != 84720 || *got.FuelStats.AvgLitersPer100Km != 8 {
		t.Fatalf("stale car: %+v", got)
	}
}

func TestFuelCompletionBankAndReconciliation(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const car = "/api/v1/cars/1"
	const summary = car + "/summary?month=2026-11"
	hint := func() *domain.FuelCompletion {
		return response[domain.FuelHistory](t, request(api, "GET", car+"/analytics/fuel?month=2026-12", "", cookie), 200).Completion
	}
	requireStatus(t, request(api, "POST", car+"/expenses",
		`{"category":"fuel","date":"2026-10-31","amountKopecks":200000,"odometerKm":84220}`, cookie), 201)
	requireStatus(t, request(api, "POST", car+"/bank-imports", bankBody, cookie, "Idempotency-Key", "import"), 200)
	if hint() != nil {
		t.Fatal("bank-created partial fill suggested")
	}
	requireStatus(t, request(api, "DELETE", car+"/bank-imports/1", "", cookie), 204)
	paid := response[testExpense](t, request(api, "POST", car+"/expenses",
		`{"category":"fuel","date":"2026-11-07","amountKopecks":285050,"liters":40}`, cookie), 201)
	if c := hint(); c == nil || c.Reconciled || c.Missing != "odometer" || *c.Liters != 40 {
		t.Fatalf("wrong unlinked hint: %+v", c)
	}
	bank := response[domain.BankHistory](t, request(api, "GET", car+"/bank-imports?from=2026-11-01&to=2026-11-30", "", cookie), 200)
	link := fmt.Sprintf(`{"items":[%s,"linkExpenseId":%d}],"reconciliation":{"month":"2026-11","revision":%d}}`,
		strings.TrimSuffix(bankItem, "}"), paid.ID, bank.MonthRevisions["2026-11"])
	requireStatus(t, request(api, "POST", car+"/bank-imports", link, cookie, "Idempotency-Key", "link"), 200)
	if c := hint(); c == nil || !c.Reconciled || c.ID != paid.ID {
		t.Fatalf("manual expense lost or wrong month checked: %+v", c)
	}
	path := fmt.Sprintf("%s/expenses/%d", car, paid.ID)
	patch := func(reconciled bool, status int) {
		requireStatus(t, request(api, "PATCH", path, completionPatch(paid.Expense, reconciled, `"odometerKm":84720`), cookie), status)
	}
	patch(false, 409)
	if requireSummary(t, request(api, "GET", summary, "", cookie), 285050, 1, 1, 40).ReconciledAt == "" {
		t.Fatal("stale hint cleared reconciliation without a warning")
	}
	patch(true, 200)
	if requireSummary(t, request(api, "GET", summary, "", cookie), 285050, 1, 1, 40).ReconciledAt != "" {
		t.Fatal("reconciliation remained on edited month")
	}
}

func TestFuelCompletionScopeAndStaleHints(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 623), loginAs(t, api, 624)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	other := carPath(listCars(t, api, editor)[0].ID)
	grantCarEditor(t, f, carID, 623, 624)
	hint := func(path string, cookie *http.Cookie) *domain.FuelCompletion {
		return response[domain.FuelHistory](t, request(api, "GET", path+"/analytics/fuel?month=2026-12", "", cookie), 200).Completion
	}
	fill := func(cookie *http.Cookie, date string) domain.Expense {
		return response[domain.Expense](t, request(api, "POST", car+"/expenses",
			fmt.Sprintf(`{"category":"fuel","amountKopecks":252000,"date":%q}`, date), cookie), 201)
	}
	paid := fill(owner, "2026-12-07")
	if hint(car, owner) == nil || hint(car, editor) != nil || hint(other, editor) != nil {
		t.Fatal("incorrect hint scope")
	}
	fields := `"odometerKm":84220`
	path := fmt.Sprintf("/expenses/%d", paid.ID)
	body := completionPatch(paid, false, fields)
	requireStatus(t, request(api, "PATCH", car+path, body, editor), 403)
	requireStatus(t, request(api, "PATCH", other+path, body, editor), 404)
	own := fill(editor, "2026-12-12")
	if c := hint(car, editor); c == nil || c.ID != own.ID {
		t.Fatalf("missing own suggestion: %+v", c)
	}
	requireStatus(t, request(api, "PATCH", car+path, body, owner), 409)
	ownPath := fmt.Sprintf("%s/expenses/%d", car, own.ID)
	warranty := car + "/warranties/12345678-1234-4321-8123-123456789abc"
	requireStatus(t, request(api, "PUT", warranty,
		fmt.Sprintf(`{"expenseId":%d,"title":"Гарантия","startDate":"2026-01-01","months":12}`, own.ID), owner), 204)
	if hint(car, editor) != nil {
		t.Fatal("editor cannot change a payment linked to a warranty")
	}
	requireStatus(t, request(api, "PATCH", ownPath, completionPatch(own, false, fields), editor), 403)
	requireStatus(t, request(api, "DELETE", warranty, "", owner), 204)
	requireStatus(t, request(api, "PATCH", ownPath, `{"comment":"новый чек"}`, editor), 200)
	requireStatus(t, request(api, "PATCH", ownPath, completionPatch(own, false, fields), editor), 409)
	current := hint(car, editor)
	if current == nil || current.OdometerKm != nil || current.Comment != "новый чек" {
		t.Fatalf("stale write overwrote another edit: %+v", current)
	}
	requireStatus(t, request(api, "PATCH", ownPath, completionPatch(current.Expense, false, fields), editor), 200)
	fill(owner, "2026-12-12")
	if hint(car, owner) != nil {
		t.Fatal("same date and amount cannot distinguish the two payments")
	}
	fill(editor, "2026-12-13")
	if _, err := f.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 623)`); err != nil {
		t.Fatal(err)
	}
	if hint(car, owner) != nil || hint(car, editor) != nil {
		t.Fatal("read-only garage suggested an edit")
	}
}

func TestFuelCompletionBetweenFullTanks(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const car = "/api/v1/cars/1"
	fill := func(body string) domain.Expense {
		return response[domain.Expense](t, request(api, "POST", car+"/expenses", body, cookie), 201)
	}
	history := func(month string) domain.FuelHistory {
		return response[domain.FuelHistory](t, request(api, "GET", car+"/analytics/fuel?month="+month, "", cookie), 200)
	}
	fill(`{"category":"fuel","date":"2025-12-30","amountKopecks":200000,"odometerKm":84220}`)
	start := fill(`{"category":"fuel","date":"2026-01-02","amountKopecks":240000,"liters":35}`)
	partial := fill(`{"category":"fuel","date":"2026-01-03","amountKopecks":63000,"isFullTank":false}`)
	fill(`{"category":"fuel","date":"2026-01-03","amountKopecks":189000,"liters":30,"odometerKm":85220}`)
	if h := history("2026-12"); h.Completion == nil || h.Completion.ID != partial.ID || h.Guidance != "multiple" {
		t.Fatalf("expected latest missing partial: %+v", h)
	}
	patch := func(e domain.Expense, fields string, code int) {
		requireStatus(t, request(api, "PATCH", fmt.Sprintf("%s/expenses/%d", car, e.ID),
			completionPatch(e, false, fields), cookie), code)
	}
	patch(partial, `"liters":10,"isFullTank":true,"odometerKm":85220`, 400)
	patch(partial, `"liters":10`, 200)
	if c := history("2026-12").Completion; c == nil || c.ID != start.ID || c.AfterKm != 84220 || c.BeforeKm != 85220 {
		t.Fatalf("wrong opening mileage bounds: %+v", c)
	}
	patch(start, `"odometerKm":84220`, 400)
	patch(start, `"odometerKm":85220`, 400)
	patch(start, `"odometerKm":84720`, 200)
	h := history("2026-12")
	if len(h.Consumption) != 2 || h.Consumption[0].StartDate != "2025-12-30" || *h.Consumption[0].LitersPer100Km != 7 ||
		h.Consumption[1].StartDate != start.Date || *h.Consumption[1].LitersPer100Km != 8 || h.Completion != nil {
		t.Fatalf("incorrect readings across window boundary: %+v", h)
	}
	if h = history("2025-12"); h.Completion != nil || len(h.Consumption) != 1 {
		t.Fatalf("later fills affected an earlier window: %+v", h)
	}
}
