package reminders

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf16"

	"checkin/server/internal/domain"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

type telegramCapture struct {
	mu      sync.Mutex
	texts   []string
	markups []string
}

func newTelegramServer(t *testing.T, wantChat string) (*telegramCapture, func(), *bot.Bot) {
	t.Helper()
	capture := &telegramCapture{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if err := req.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if req.URL.Path != "/bot123:test/sendMessage" {
			t.Errorf("unexpected Telegram path: %s", req.URL.Path)
		}
		if wantChat != "" && req.FormValue("chat_id") != wantChat {
			t.Errorf("chat_id = %q, want %q", req.FormValue("chat_id"), wantChat)
		}
		capture.mu.Lock()
		capture.texts = append(capture.texts, req.FormValue("text"))
		capture.markups = append(capture.markups, req.FormValue("reply_markup"))
		capture.mu.Unlock()
		_, _ = io.WriteString(w, "{\"ok\":true,\"result\":{\"message_id\":42}}")
	}))
	client, err := bot.New("123:test", bot.WithServerURL(api.URL), bot.WithSkipGetMe())
	if err != nil {
		api.Close()
		t.Fatal(err)
	}
	return capture, api.Close, client
}

func TestMonthlyReportExtensionsLinksAndCoverage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 555)
	liters := int64(50000)
	prevKm, decKm := int64(10000), int64(11000)
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Date: "2026-11-20", Category: domain.Fuel, Amount: 300000, LitersML: &liters, OdometerKm: &prevKm, IsFullTank: true, TankStatus: domain.TankFull, Source: domain.Manual}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Date: "2026-12-10", Category: domain.Fuel, Amount: 500000, LitersML: &liters, OdometerKm: &decKm, IsFullTank: true, TankStatus: domain.TankFull, Comment: "Лукойл", Source: domain.Manual}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Date: "2026-12-15", Category: domain.Service, Amount: 200000, Comment: "Замена масла", Source: domain.Manual}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 10000, "2026-11-30"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 11000, "2026-12-31"); err != nil {
		t.Fatal(err)
	}
	due := "2027-01-15"
	dueKm := int64(11200)
	price := domain.Kopecks(850000)
	if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{Kind: domain.MaintenanceService, Title: "Масло", DueDate: &due, DueOdometerKm: &dueKm, ExpectedAmountKopecks: &price}, "2026-12-31"); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2027, 1, 1, 10, 0, 0, 0, moscow)
	capture, closeServer, client := newTelegramServer(t, "555")
	defer closeServer()
	svc, err := New(db, NewTelegramSenderWithBot(client), "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.sendMonthlyReport(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	if len(capture.texts) != 1 {
		capture.mu.Unlock()
		t.Fatalf("monthly report messages = %d, want 1", len(capture.texts))
	}
	text := capture.texts[0]
	capture.mu.Unlock()
	for _, want := range []string{
		"По категориям", "• Топливо · 5 000 ₽", "• Сервис · 2 000 ₽",
		"Крупнейшие расходы", "expense=", "tab=journal",
		"Топливо · 50 л · заправок 1 · расход 5,0 л/100 км",
		"Пробег · 1000 км · 7 ₽/км",
		"План на следующий месяц", "item=", "tab=maintenance",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in monthly report:\n%s", want, text)
		}
	}
	for _, private := range []string{"Лукойл", "Замена масла"} {
		if strings.Contains(text, private) {
			t.Errorf("private expense comment %q leaked to Telegram:\n%s", private, text)
		}
	}
}

func TestRecommendationsDigestButtonsAndFrequency(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 777)
	if _, err := car.DB.ExecContext(ctx, "UPDATE cars SET odometer_km = 9000, odometer_updated_at = '2027-01-01' WHERE id = ?", scope.CarID); err != nil {
		t.Fatal(err)
	}
	overdue := "2027-03-01"
	if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{Kind: domain.MaintenanceService, Title: "Масло", DueDate: &overdue}, "2027-02-01"); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Альфа", PolicyNumber: "AAA", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-03-20", EndDate: "2027-03-20",
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2027, 3, 7, 10, 0, 0, 0, moscow)
	capture, closeServer, client := newTelegramServer(t, "777")
	defer closeServer()
	svc, err := New(db, NewTelegramSenderWithBot(client), "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	// Recommendations are opt-in; the default account receives no digest.
	if err := svc.sendRecommendations(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	if len(capture.texts) != 0 {
		capture.mu.Unlock()
		t.Fatalf("disabled recommendations sent %d messages", len(capture.texts))
	}
	capture.mu.Unlock()
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		Recommendations: new(true), WeeklyDigest: new(false), MonthlyReport: new(false),
		DueSoon: new(true), Overdue: new(true),
	}); err != nil {
		t.Fatal(err)
	}
	if err := svc.sendRecommendations(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	if len(capture.texts) != 1 {
		capture.mu.Unlock()
		t.Fatalf("first digest messages = %d, want 1", len(capture.texts))
	}
	text, markup := capture.texts[0], capture.markups[0]
	capture.mu.Unlock()
	for _, want := range []string{"Персональные рекомендации", "Масло", "просрочено", "Полис ОСАГО", "Пробег не обновлялся"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in digest:\n%s", want, text)
		}
	}
	var keyboard models.InlineKeyboardMarkup
	if err := json.Unmarshal([]byte(markup), &keyboard); err != nil {
		t.Fatal(err)
	}
	if len(keyboard.InlineKeyboard) != 3 {
		t.Fatalf("expected three item buttons, got %+v", keyboard.InlineKeyboard)
	}
	for _, row := range keyboard.InlineKeyboard {
		if len(row) != 1 || !strings.Contains(row[0].CallbackData, ":rec:view:") {
			t.Fatalf("unexpected recommendation button: %+v", row)
		}
	}
	now = now.Add(time.Hour)
	if err := svc.sendRecommendations(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	if len(capture.texts) != 1 {
		capture.mu.Unlock()
		t.Fatalf("digest repeated during cooldown: %d", len(capture.texts))
	}
	capture.mu.Unlock()
	now = now.AddDate(0, 0, 6).Add(23 * time.Hour)
	if err := svc.sendRecommendations(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	if len(capture.texts) != 2 {
		capture.mu.Unlock()
		t.Fatalf("digest did not repeat after cooldown: %d", len(capture.texts))
	}
	capture.mu.Unlock()
	list, err := car.Recommendations(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	done := false
	for _, rec := range list.Items {
		if rec.Kind == domain.RecommendationOverdue {
			if err := car.ActRecommendation(ctx, rec.Key, domain.RecommendationActionDone, now); err != nil {
				t.Fatal(err)
			}
			done = true
		}
	}
	if !done {
		t.Fatal("overdue recommendation not found")
	}
	now = now.AddDate(0, 0, 7)
	if err := svc.sendRecommendations(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	last := capture.texts[len(capture.texts)-1]
	capture.mu.Unlock()
	if strings.Contains(last, "Масло") {
		t.Fatalf("done recommendation repeated:\n%s", last)
	}
}

func TestMonthlyReportTelegramBoundsLargePlanAndPartialCoverage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 888)
	addExpense(t, car, "2026-12-20", 10000)
	if _, _, err := car.CreateReading(ctx, 10000, "2026-12-10"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 10050, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	longTitle := "Работа " + strings.Repeat("Д", 109)
	for i := range 40 {
		due := fmt.Sprintf("2027-01-%02d", 12+i%12)
		if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
			Kind: domain.MaintenanceService, Title: fmt.Sprintf("%02d %s", i, longTitle), DueDate: &due,
		}, "2026-12-31"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Альфа", PolicyNumber: "AAA", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-01-10", EndDate: "2027-01-10",
	}); err != nil {
		t.Fatal(err)
	}
	capture, closeServer, client := newTelegramServer(t, "888")
	defer closeServer()
	svc, err := New(db, NewTelegramSenderWithBot(client), "https://garage.example", func() time.Time {
		return time.Date(2027, 1, 1, 10, 0, 0, 0, moscow)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.sendMonthlyReport(ctx, scope); err != nil {
		t.Fatal(err)
	}
	capture.mu.Lock()
	if len(capture.texts) != 1 {
		capture.mu.Unlock()
		t.Fatalf("sends = %d", len(capture.texts))
	}
	text := capture.texts[0]
	capture.mu.Unlock()
	if units := len(utf16.Encode([]rune(text))); units > 4096 {
		t.Fatalf("monthly report is %d UTF-16 units, exceeds Telegram limit", units)
	}
	for _, want := range []string{"План на следующий месяц", "Ещё в плане", "action=passport", "неполное покрытие замеров", "стоимость километра не рассчитана"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in bounded report: %q", want, text)
		}
	}
	if strings.Contains(text, "2 ₽/км") {
		t.Fatalf("partial coverage still produced cost/km:\n%s", text)
	}
}
