package httpapi_test

import (
	"encoding/csv"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestExpenseDetailsRESTAndCSV(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/expenses"

	original := response[domain.Expense](t, request(api, "POST", path,
		`{"category":"service","amountKopecks":100000,"date":"2026-04","datePrecision":"month","source":"sber","externalTransactionId":"op-1","subcategory":"tire_set","lineItems":[{"kind":"work","name":"Замена масла","quantity":1,"amountKopecks":100000}]}`,
		cookie, "Idempotency-Key", "details-1"), http.StatusCreated)
	if original.Date != "2026-04-01" || original.DatePrecision != domain.DateMonth ||
		original.Subcategory != "tire_set" || original.ExternalTransactionID == nil || *original.ExternalTransactionID != "op-1" ||
		len(original.LineItems) != 1 || original.LineItems[0].Name != "Замена масла" {
		t.Fatalf("unexpected details response: %+v", original)
	}
	replay := response[domain.Expense](t, request(api, "POST", path,
		`{"category":"service","amountKopecks":100000,"date":"2026-04","datePrecision":"month","source":"sber","externalTransactionId":"op-1","subcategory":"tire_set","lineItems":[{"kind":"work","name":"Замена масла","quantity":1,"amountKopecks":100000}]}`,
		cookie, "Idempotency-Key", "details-2"), http.StatusOK)
	if replay.ID != original.ID {
		t.Fatalf("external transaction replay created a new expense: %d vs %d", replay.ID, original.ID)
	}

	fuel := response[domain.Expense](t, request(api, "POST", path,
		`{"category":"fuel","amountKopecks":50000,"date":"2026-04-02","liters":25,"tankStatus":"unknown","comment":"АЗС"}`,
		cookie, "Idempotency-Key", "details-fuel"), http.StatusCreated)
	if fuel.TankStatus != domain.TankUnknown || fuel.IsFullTank {
		t.Fatalf("unknown tank status = %+v", fuel)
	}
	patched := response[domain.Expense](t, request(api, "PATCH", fmt.Sprintf("%s/%d", path, fuel.ID),
		`{"tankStatus":"partial"}`, cookie), http.StatusOK)
	if patched.TankStatus != domain.TankPartial || patched.IsFullTank {
		t.Fatalf("patched tank status = %+v", patched)
	}

	refund := response[domain.Expense](t, request(api, "POST", path,
		fmt.Sprintf(`{"category":"service","amountKopecks":30000,"date":"2026-04-03","refundOfExpenseId":%d,"refundReason":"Гарантия"}`, original.ID),
		cookie, "Idempotency-Key", "details-refund"), http.StatusCreated)
	if !refund.IsRefund || refund.RefundOfExpenseID == nil || *refund.RefundOfExpenseID != original.ID || refund.RefundReason != "Гарантия" {
		t.Fatalf("refund response = %+v", refund)
	}
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-04", "", cookie), 120000, 3, 1, 25)

	exported := request(api, "GET", path+"/csv/export?month=2026-04", "", cookie)
	requireStatus(t, exported, http.StatusOK)
	rows, err := csv.NewReader(strings.NewReader(exported.Body.String())).ReadAll()
	if err != nil || len(rows) != 4 {
		t.Fatalf("csv rows=%d err=%v", len(rows), err)
	}
	header := strings.Join(rows[0], ",")
	if !strings.Contains(header, "date_precision") || !strings.Contains(header, "line_items") || !strings.Contains(header, "refund_of_expense_id") {
		t.Fatalf("missing detail columns in export: %s", header)
	}
	foundMonth := false
	for _, row := range rows[1:] {
		if row[0] == "2026-04" && row[10] == "month" {
			foundMonth = true
		}
	}
	if !foundMonth {
		t.Fatalf("month-only date was not exported as YYYY-MM: %v", rows)
	}
}

func TestExpenseReplayIncludesDetails(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/expenses"
	post := func(key, body string, status int) domain.Expense {
		t.Helper()
		return response[domain.Expense](t, request(api, "POST", path, body, cookie, "Idempotency-Key", key), status)
	}
	const base = `{"category":"service","amountKopecks":10000,"date":"2026-04-01"`
	a := post("a", base+"}", 201)
	b := post("b", base+"}", 201)
	const fuel = `{"category":"fuel","amountKopecks":50000,"liters":25,"tankStatus":"partial"}`
	post("fuel", fuel, 201)
	refund := fmt.Sprintf(`%s,"refundOfExpenseId":%d,"refundReason":"test"}`, base, a.ID)
	post("refund", refund, 201)
	for _, tc := range []struct{ key, body string }{
		{"fuel", strings.Replace(fuel, "partial", "unknown", 1)},
		{"refund", strings.Replace(refund, "test", "changed", 1)},
		{"refund", fmt.Sprintf(`%s,"refundOfExpenseId":%d,"refundReason":"test"}`, base, b.ID)},
		{"a", base + `,"datePrecision":"month"}`},
		{"a", base + `,"subcategory":"tire_set"}`},
		{"a", base + `,"externalTransactionId":"abc"}`},
		{"a", base + `,"lineItems":[{"kind":"work","name":"work","quantity":1,"amountKopecks":10000}]}`},
		{"a", base + `,"links":[{"targetType":"external","targetId":1}]}`},
	} {
		t.Run(tc.body, func(t *testing.T) {
			requireErrorCode(t, request(api, "POST", path, tc.body, cookie, "Idempotency-Key", tc.key), 400, "validation_error", "Idempotency-Key")
		})
	}
	post("refund", strings.Replace(refund, "test", " test ", 1), 200)
	const linked = base + `,"links":[{"targetType":"external","targetId":%d},{"targetType":"external","targetId":%d}]}`
	post("links", fmt.Sprintf(linked, 1, 2), 201)
	post("links", fmt.Sprintf(linked, 2, 1), 200)
}
