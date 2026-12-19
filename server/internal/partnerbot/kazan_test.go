package partnerbot

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/pilot"
	"checkin/server/internal/storetest"
)

type kazanOwner struct {
	t       *testing.T
	handler http.Handler
	cookie  *http.Cookie
	base    string
}

func (a *kazanOwner) call(method, path, key string, body any, want int, out any) {
	a.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			a.t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, a.base+path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	if a.cookie != nil {
		req.AddCookie(a.cookie)
	}
	w := httptest.NewRecorder()
	a.handler.ServeHTTP(w, req)
	if w.Code != want {
		a.t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body.String())
	}
	if path == "/auth/dev-login" {
		cookies := w.Result().Cookies()
		if len(cookies) != 1 || cookies[0].Name != "checkin_session" {
			a.t.Fatal("missing dev session")
		}
		a.cookie = cookies[0]
	}
	if want < 400 {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			a.t.Fatal(err)
		}
	}
}

func (a *kazanOwner) action(id int64, action string, body any, want int) pilot.Request {
	a.t.Helper()
	var result pilot.Request
	a.call("POST", fmt.Sprintf("/pilot/%d/%s", id, action), "", body, want, &result)
	return result
}

func (a *kazanOwner) request(id int64) pilot.Request {
	a.t.Helper()
	var board pilot.Board
	a.call("GET", "/pilot", "", nil, 200, &board)
	for _, r := range board.Requests {
		if r.ID == id {
			return r
		}
	}
	a.t.Fatalf("missing request %d", id)
	return pilot.Request{}
}

// TestKazanPilotJourney runs the owner and partner paths against one temporary
// garage. Telegram updates and replies stay in-process. No poller is started.
func TestKazanPilotJourney(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "kazan.sqlite"))
	identity := auth.New(db, auth.Config{DevBypass: true})
	defer identity.Close()
	first := pilot.Partner{ID: "one", TelegramID: 101, Kind: "service", Name: "СТО 1", Address: "Казань, бокс 1"}
	second := pilot.Partner{ID: "two", TelegramID: 102, Kind: "service", Name: "СТО 2", Address: "Казань, бокс 2"}
	parts := pilot.Partner{ID: "parts", TelegramID: 103, Kind: "shop", Name: "Магазин", Address: "Казань, склад"}
	partners := []pilot.Partner{first, second, parts}
	if err := db.BindPartners(t.Context(), partners, 123); err != nil {
		t.Fatal(err)
	}
	b, err := New("123:test", partners, db)
	if err != nil {
		t.Fatal(err)
	}
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir, Partners: partners})
	// Start at 15:00 Kazan time tomorrow so the test session stays valid
	// against SQLite's wall clock while the in-process clock advances.
	start := time.Now().UTC().Truncate(24 * time.Hour).Add(36 * time.Hour)
	synctest.Test(t, func(t *testing.T) {
		time.Sleep(time.Until(start))
		ctx := t.Context()
		owner := kazanOwner{t: t, handler: api, base: "/api/v1"}
		var session auth.Session
		owner.call("POST", "/auth/dev-login", "", map[string]int64{"telegramId": 10001}, 200, &session)
		if !session.Authenticated || session.User == nil || len(session.Cars) != 1 {
			t.Fatal("expected one test car")
		}
		owner.base += fmt.Sprintf("/cars/%d", session.Cars[0].ID)
		chat := func(p pilot.Partner, updateID int64, cmd string) string {
			t.Helper()
			u := message(p, cmd)
			u.ID = updateID
			u.Message.ID = int(updateID)
			var reply string
			b.handle(t.Context(), u, func(_ context.Context, id int64, text, template string) error {
				if id != p.TelegramID {
					t.Fatalf("misdirected reply to %d", id)
				}
				reply += text + template
				return nil
			})
			return reply
		}
		for _, p := range partners {
			if reply := chat(p, 1, "/ready"); !strings.Contains(reply, "Приём новых заявок открыт") {
				t.Fatalf("could not open intake for %s: %s", p.ID, reply)
			}
		}
		today := pilot.Now()[:10]
		var item domain.MaintenanceItem
		owner.call("POST", "/maintenance", "", map[string]any{
			"kind": "service", "title": "Замена масла", "notes": "Личная заметка",
			"dueDate": today, "intervalMonths": 12,
		}, 201, &item)
		var stock domain.Supply
		owner.call("POST", "/supplies", "stock", domain.CreateSupplyInput{
			Name: "Масло", Location: domain.SupplyGarage, Unit: domain.SupplyMilliliters, Quantity: 1000, PurchaseDate: today,
		}, 201, &stock)

		// An uninvited service cannot see or answer the first request.
		draft := pilot.Draft{
			Kind: "maintenance", SourceID: item.ID, ExpectedTitle: item.Title, ExpectedVehicle: session.Cars[0].Name,
			Partners: []string{first.ID}, Needs: []pilot.Need{},
		}
		var old pilot.Request
		owner.call("POST", "/pilot", "first", draft, 201, &old)
		if text := chat(second, 1, "/requests"); strings.Contains(text, item.Title) {
			t.Fatal(text)
		}
		chat(second, 2, fmt.Sprintf("/offer %d %sT16:00 0 40000", old.ID, today))
		if r := owner.request(old.ID); r.State != "open" || len(r.Offers) != 0 || len(r.Options) != 0 || r.Booking != nil {
			t.Fatalf("request without answers: %+v", r)
		}
		chat(first, 3, fmt.Sprintf("/offer %d %sT15:05 0 35000", old.ID, today))
		chat(first, 4, fmt.Sprintf("/offer %d %sT16:00 0 40000", old.ID, today))
		options := owner.request(old.ID).Options
		if len(options) != 2 {
			t.Fatalf("expected two windows, got %+v", options)
		}
		time.Sleep(6 * time.Minute)
		owner.action(old.ID, "book", options[0], 409)
		owner.action(old.ID, "book", options[1], 200)
		if r := owner.action(old.ID, "cancel", struct{}{}, 200); r.State != "cancelled" {
			t.Fatalf("cancellation: %+v", r)
		}
		t.Log("Посторонняя СТО не видит заявку. Просроченное предложение отклонено, бронь другого окна отменена.")

		// Reuse the released window. The shop only needs the missing four litres.
		draft.Partners = []string{first.ID, second.ID, parts.ID}
		draft.Scope = "Замена с промывкой"
		draft.Note = "После обеда"
		draft.Needs = []pilot.Need{{Name: stock.Name, Unit: "ml", Quantity: 5000, SupplyID: stock.ID, FromStock: 1000}}
		var r pilot.Request
		owner.call("POST", "/pilot", "second", draft, 201, &r)
		id := r.ID
		if text := chat(parts, 5, "/requests"); !strings.Contains(text, "4000 мл") || strings.Contains(text, "5000 мл") || strings.Contains(text, item.Notes) {
			t.Fatal(text)
		}
		if text := chat(first, 6, "/requests"); !strings.Contains(text, "5000 мл") || !strings.Contains(text, draft.Scope) || !strings.Contains(text, draft.Note) || strings.Contains(text, item.Notes) {
			t.Fatal(text)
		}
		chat(first, 7, fmt.Sprintf("/offer %d %sT16:00 8000 0 Замена с промывкой", id, today))
		chat(second, 8, fmt.Sprintf("/offer %d %sT17:00 0 40000 работа=10000 Всё включено", id, today))
		r = owner.request(id)
		if len(r.Offers) != 2 || len(r.Options) != 1 || r.Options[0].Mode != "turnkey" || r.Options[0].Total != 4_000_000 {
			t.Fatalf("incomplete basket offered for booking: %+v", r)
		}
		if o := r.Offers[1]; o.ID != r.Options[0].OfferID || o.TurnkeyLabor != 1_000_000 || o.Turnkey-o.TurnkeyLabor != 3_000_000 {
			t.Fatalf("turnkey breakdown: %+v", o)
		}
		for range 2 {
			reply := chat(parts, 9, fmt.Sprintf("/parts %d %sT15:30 500 проверено\n1 оригинал OIL-4 29000", id, today))
			if !strings.Contains(reply, "отправлено") {
				t.Fatal(reply)
			}
		}
		r = owner.request(id)
		if len(r.Offers) != 3 || len(r.Options) != 2 {
			t.Fatalf("offers after Telegram retry: %+v", r)
		}
		basket, full := r.Options[0], r.Options[1]
		if basket.Mode != "basket" || basket.Total != 3_750_000 || len(basket.Purchases) != 1 || basket.Purchases[0].Price != 2_900_000 ||
			!basket.Purchases[0].Compatible || full.Mode != "turnkey" || full.Total != 4_000_000 || len(full.Purchases) != 0 {
			t.Fatalf("comparison: %+v", r.Options)
		}
		t.Logf("Работа, детали и доставка — %s. Под ключ — %s.",
			domain.FormatRublesRU(domain.Kopecks(basket.Total)), domain.FormatRublesRU(domain.Kopecks(full.Total)))
		r = owner.action(id, "book", basket, 200)
		if r.State != "booked" || r.Booking == nil || r.Booking.Total != basket.Total {
			t.Fatalf("booking: %+v", r)
		}
		if text := chat(parts, 10, "/requests"); !strings.Contains(text, first.Address) || !strings.Contains(text, "OIL-4 · 4000 мл") || strings.Contains(text, second.Address) {
			t.Fatal(text)
		}
		if text := chat(second, 11, "/requests"); strings.Contains(text, item.Title) {
			t.Fatal(text)
		}

		chat(first, 12, fmt.Sprintf("/revise %d 9000 Замена с промывкой и диагностикой", id))
		r = owner.request(id)
		if r.Revision == nil || r.Revision.Amount != 900_000 || r.Agreement != nil {
			t.Fatalf("pending change: %+v", r)
		}
		time.Sleep(time.Hour)
		report := fmt.Sprintf("/report %d %s 9500 6 Замена с промывкой и диагностикой", id, today)
		chat(first, 13, report)
		if owner.request(id).Report != nil {
			t.Fatal("submitted report with pending changes")
		}
		stale := *r.Revision
		stale.Amount--
		owner.action(id, "agree", map[string]pilot.Revision{"revision": stale}, 409)
		r = owner.action(id, "agree", map[string]pilot.Revision{"revision": *r.Revision}, 200)
		if r.Revision != nil || r.Agreement == nil || r.Agreement.Amount != 900_000 || r.Booking == nil || r.Booking.Total != basket.Total {
			t.Fatalf("accepted change: %+v", r)
		}
		chat(second, 14, report)
		if owner.request(id).Report != nil {
			t.Fatal("report from another service")
		}
		chat(first, 15, report)
		r = owner.request(id)
		if r.State != "reported" || r.Report == nil || r.Report.Amount != 950_000 || r.Report.WarrantyMonths != 6 || r.LogID != 0 {
			t.Fatalf("report: %+v", r)
		}

		// A prepayment on another day must not count as another visit.
		var paid domain.Expense
		owner.call("POST", "/expenses", "paid", map[string]any{
			"category": "service", "date": domain.AddCalendarDays(today, -1), "amountKopecks": 2_950_000, "comment": "Детали с доставкой",
		}, 201, &paid)
		km := int64(65_000)
		input := pilot.Confirm{
			Report: *r.Report, OdometerKm: &km,
			Supplies: []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 1000}},
			Payments: []pilot.Payment{{Amount: r.Report.Amount}, {ExpenseID: paid.ID, Amount: int64(paid.Amount)}},
		}
		owner.action(id, "confirm", input, 409)
		input.AcceptChanges = true
		// Fail the last write, after the log, payments, stock and warranty.
		if _, err := db.DB.ExecContext(ctx, `CREATE TRIGGER fail_visit BEFORE UPDATE OF state ON pilot_requests
			WHEN NEW.state='confirmed' BEGIN SELECT RAISE(ABORT, 'fail_visit'); END`); err != nil {
			t.Fatal(err)
		}
		owner.action(id, "confirm", input, 500)
		var changes int
		err := db.DB.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM service_logs) + (SELECT count(*) FROM warranties)
			+ (SELECT count(*) FROM expenses WHERE id<>?) + (SELECT count(*) FROM supply_uses)
			+ (SELECT count(*) FROM maintenance_items WHERE last_done_date IS NOT NULL)
			+ (SELECT count(*) FROM odometer_readings)`, paid.ID).Scan(&changes)
		if err != nil || changes != 0 || owner.request(id).State != "reported" {
			t.Fatalf("partial confirmation: %d writes, %v", changes, err)
		}
		if _, err := db.DB.ExecContext(ctx, "DROP TRIGGER fail_visit"); err != nil {
			t.Fatal(err)
		}
		t.Log("Ошибка на последнем шаге откатила изменения. Наряд ожидает подтверждения.")

		var logID int64
		for range 2 {
			saved := owner.action(id, "confirm", input, 200)
			if saved.State != "confirmed" || saved.LogID == 0 || logID != 0 && saved.LogID != logID ||
				len(saved.Payments) != 2 || !slices.Contains(saved.Payments, input.Payments[1]) {
				t.Fatalf("confirmation: %+v", saved)
			}
			logID = saved.LogID
		}
		owner.checkGarage(owner.request(id), km)
	})
}

func kazanItems[T any](a *kazanOwner, path string) []T {
	a.t.Helper()
	var response struct {
		Items []T `json:"items"`
	}
	a.call("GET", path, "", nil, 200, &response)
	return response.Items
}

func (a *kazanOwner) checkGarage(visit pilot.Request, km int64) {
	t := a.t
	t.Helper()
	if visit.Agreement == nil || visit.Agreement.Amount != 900_000 || visit.Report == nil || visit.Report.Amount != 950_000 {
		t.Fatalf("lost agreement or report: %+v", visit)
	}
	date := visit.Report.Date
	var summary domain.Summary
	a.call("GET", "/summary?period=all", "", nil, 200, &summary)
	if summary.ServiceVisitCount != 1 || summary.EntryCount != 2 || summary.TotalKopecks == nil || summary.TotalKopecks.Int64() != 3_900_000 {
		t.Fatalf("summary: %+v", summary)
	}
	expenses := kazanItems[domain.Expense](a, "/expenses")
	if len(expenses) != 2 || expenses[0].Amount+expenses[1].Amount != 3_900_000 {
		t.Fatalf("payments: %+v", expenses)
	}
	logs := kazanItems[domain.ServiceLog](a, "/service-logs")
	if len(logs) != 1 || logs[0].ID != visit.LogID || logs[0].Amount == nil || *logs[0].Amount != 3_900_000 ||
		logs[0].MaintenanceItemID == nil || *logs[0].MaintenanceItemID != visit.SourceID || len(logs[0].Supplies) != 1 {
		t.Fatalf("history: %+v", logs)
	}
	if left := kazanItems[domain.Supply](a, "/supplies"); len(left) != 0 {
		t.Fatalf("stock: %+v", left)
	}
	var plan domain.MaintenanceOverview
	a.call("GET", "/maintenance", "", nil, 200, &plan)
	jobs := plan.Items
	if plan.OdometerKm != km || len(jobs) != 1 || jobs[0].LastDoneDate == nil || *jobs[0].LastDoneDate != date ||
		jobs[0].DueDate == nil || *jobs[0].DueDate != domain.AddCalendarMonths(date, 12) {
		t.Fatalf("maintenance: %+v", plan)
	}
	w := kazanItems[domain.Warranty](a, "/warranties")
	if len(w) != 1 || w[0].ServiceLogID == nil || *w[0].ServiceLogID != visit.LogID || w[0].Months != 6 {
		t.Fatalf("warranty: %+v", w)
	}
	t.Logf("Итог имитации после изменения цены — %s. Два платежа, одна запись, гарантия на %d мес.",
		domain.FormatRublesRU(*logs[0].Amount), w[0].Months)
}
