package reminders

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

func monthlyReportText(r *store.MonthlyReport, currency string) string {
	return monthlyReportHTML(r, currency, monthlyReportLinks{})
}

func addExpense(t *testing.T, car *store.CarStore, date string, amount domain.Kopecks) {
	t.Helper()
	expense := domain.Expense{Date: date, Category: domain.Fuel, Amount: amount, Source: domain.Manual}
	if _, _, err := car.CreateExpenseWithTemplate(t.Context(), expense, "", nil); err != nil {
		t.Fatal(err)
	}
}

func TestMonthlyReportTelegram(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	addExpense(t, car, "2026-09-30", 1200000)
	addExpense(t, car, "2026-10-31", 1200000)
	addExpense(t, car, "2026-11-30", 1200000)
	addExpense(t, car, "2026-12-01", 1000000)
	addExpense(t, car, "2026-12-31", 500050)
	addExpense(t, car, "2027-01-01", 999999)
	if _, _, err := car.CreateReading(ctx, 81000, "2026-11-30"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 81600, "2026-12-31"); err != nil {
		t.Fatal(err)
	}
	price := domain.Kopecks(850000)
	for date, title := range map[string]string{
		"2027-01-15": "Масло", "2027-01-23": "ОСАГО", "2027-02-02": "Шины",
	} {
		item := domain.MaintenanceItem{Kind: domain.MaintenanceService, Title: title, DueDate: &date}
		if title == "Масло" {
			item.DueOdometerKm = new(int64(81850)) // 13 days at 600 km per 31 days
		}
		if title != "ОСАГО" {
			item.ExpectedAmountKopecks = &price
		}
		if _, err := car.CreateMaintenance(ctx, item, "2026-12-31"); err != nil {
			t.Fatal(err)
		}
	}

	messages := make(chan string, 4)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if err := req.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if req.URL.Path != "/bot123:test/sendMessage" || req.FormValue("chat_id") != "1234" {
			t.Errorf("unexpected Telegram request: %s %v", req.URL.Path, req.Form)
		}
		if req.FormValue("parse_mode") != "HTML" {
			t.Errorf("monthly report parse_mode = %q, want HTML", req.FormValue("parse_mode"))
		}
		if req.FormValue("disable_notification") != "true" {
			t.Errorf("monthly report disable_notification = %q, want true", req.FormValue("disable_notification"))
		}
		var keyboard models.InlineKeyboardMarkup
		if err := json.Unmarshal([]byte(req.FormValue("reply_markup")), &keyboard); err != nil {
			t.Error(err)
		}
		rows := keyboard.InlineKeyboard
		if len(rows) != 2 || len(rows[0]) != 1 || rows[0][0].Text != "Сверить месяц" || rows[0][0].WebApp == nil ||
			len(rows[1]) != 1 || rows[1][0].Text != "Уведомления" || rows[1][0].CallbackData != "notif:menu" {
			t.Errorf("unexpected reconciliation link: %+v", rows)
		} else if link := reminderDestination(t, rows[0][0].WebApp.URL); link != "https://garage.example/?bank=1&car=1&month=2026-12&tab=expenses" {
			t.Errorf("unexpected reconciliation destination: %s", link)
		}
		messages <- req.FormValue("text")
		_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":42}}`)
	}))
	defer api.Close()
	client, err := bot.New("123:test", bot.WithServerURL(api.URL), bot.WithSkipGetMe())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2027, 1, 1, 6, 59, 0, 0, time.UTC)
	service, err := New(db, NewTelegramSenderWithBot(client), "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.CheckAll(ctx); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Minute)
	if _, err := service.CheckAndSend(ctx, scope); err != nil {
		t.Fatal(err)
	}
	if len(messages) != 0 {
		t.Fatal("sent before 10:00 MSK or from the manual reminder check")
	}
	for range 2 {
		if _, err := service.CheckAll(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if len(messages) != 1 {
		t.Fatalf("got %d messages, want one", len(messages))
	}
	var recorded int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM retention_events
		WHERE user_id = ? AND car_id = ? AND event = 'notification_sent'
		  AND notification_kind = 'monthly_report' AND target = '2026-12'`, scope.UserID, scope.CarID).Scan(&recorded); err != nil || recorded != 1 {
		t.Fatalf("monthly send tracking: count %d, err %v", recorded, err)
	}
	got := <-messages
	t.Logf("sendMessage:\n%s", got)
	for _, want := range []string{
		"декабрь 2026", "Мой автомобиль", "15 000,50 ₽", "операций 2", "ноябрь 2026", "12 000 ₽",
		"+3 000,50 ₽", "+25%", "600 км", "25 ₽/км", "январь 2027",
		"Поездки · по истории 12 000 ₽, по записям 15 000,50 ₽",
		"Ориентир с резервом · 17 666,67 ₽, из них на топливо, мойку и парковку · 12 000 ₽",
		"Копилка авто", "Отложите в этом месяце 5 666,67 ₽", "до 31 марта 2027",
		"14.01 по пробегу · Масло · 8 500 ₽", "23.01 · ОСАГО · цена неизвестна", "Без оценки · 1", "02.02 · Шины · 8 500 ₽",
		"План на следующий месяц", "• 14.01 · Масло · 8 500 ₽", "Итого · 8 500 ₽",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in report", want)
		}
	}
	if strings.Contains(got, "Ожидаемые траты") {
		t.Error("legacy calendar-only heading still visible")
	}
	plan := got[strings.Index(got, "План на следующий месяц"):strings.Index(got, "Копилка авто")]
	if strings.Contains(plan, "ОСАГО") || strings.Contains(plan, "Шины") {
		t.Errorf("calendar-only items leaked into the next-month plan:\n%s", plan)
	}
}

func TestMonthlyReportExactTotalsAndShortPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 101)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{WeeklyDigest: new(false)}); err != nil {
		t.Fatal(err)
	}
	addExpense(t, car, "2026-01-01", 1)
	addExpense(t, car, "2026-02-01", 9223372036854775807)
	addExpense(t, car, "2026-02-28", 1)
	for i, day := range []string{"30", "20", "15", "10"} {
		price := domain.Kopecks((i + 1) * 10000)
		due := "2026-03-" + day
		if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
			Kind: domain.MaintenanceService, Title: "ТО " + day, DueDate: &due, ExpectedAmountKopecks: &price,
		}, "2026-02-28"); err != nil {
			t.Fatal(err)
		}
	}
	sender := &fakeSender{}
	svc, err := New(db, sender, "", func() time.Time { return time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC) })
	if err != nil {
		t.Fatal(err)
	}
	if _, err = svc.CheckAll(ctx); err != nil || len(sender.sends) != 1 {
		t.Fatalf("report = %+v, %v", sender.sends, err)
	}
	text := sender.sends[0].text
	for _, want := range []string{"92 233 720 368 547 758,08 ₽", "+922337203685477580700%",
		"Отложите в этом месяце 333,34 ₽", "ТО 10", "ТО 15", "ТО 20", "Ещё в плане · 1"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in %q", want, text)
		}
	}
	if strings.Contains(text, "ТО 30") {
		t.Errorf("expected only the three nearest items, got %q", text)
	}
	if strings.Contains(text, "План на следующий месяц") {
		t.Errorf("calendar-only maintenance opened the next-month plan: %s", text)
	}
}

func TestMonthlyReportNextMonthPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	_, car := activeCar(t, db, 4242)
	addExpense(t, car, "2027-02-20", 10000)
	if _, _, err := car.CreateReading(ctx, 10000, "2027-02-01"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 11000, "2027-02-28"); err != nil {
		t.Fatal(err)
	}
	price := domain.Kopecks(850000)
	dueKm := int64(11200)
	if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Масло", DueOdometerKm: &dueKm, ExpectedAmountKopecks: &price,
	}, "2027-02-28"); err != nil {
		t.Fatal(err)
	}
	premium := domain.Kopecks(1240000)
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Альфа <клуб>", PolicyNumber: "XXX", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-03-18", EndDate: "2027-03-18", PremiumKopecks: &premium,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Ингос", PolicyNumber: "YYY", Kind: domain.InsuranceKASKO,
		StartDate: "2026-05-01", EndDate: "2027-05-01", PremiumKopecks: &premium,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Прочее", PolicyNumber: "ZZZ", Kind: domain.InsuranceOther,
		StartDate: "2026-03-12", EndDate: "2027-03-12", PremiumKopecks: &premium,
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.UpdateTireSet(ctx, domain.SummerTires, domain.TireSetDetails{Model: "Pilot"}); err != nil {
		t.Fatal(err)
	}

	sender := &fakeSender{}
	now := time.Date(2027, 3, 1, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CheckAll(ctx); err != nil {
		t.Fatal(err)
	}
	text := monthlyReportSend(t, sender.sends)
	for _, want := range []string{
		"План на следующий месяц",
		"• 07.03 · Масло · 8 500 ₽",
		"• 15.03–20.04 · Переобувка на летние",
		"• 18.03 · ОСАГО · Альфа <клуб> · 12 400 ₽",
		"Итого по известным ценам · 20 900 ₽",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in\n%s", want, text)
		}
	}
	if strings.Contains(text, "КАСКО") || strings.Contains(text, "Прочее") {
		t.Errorf("plan included a policy outside the month:\n%s", text)
	}

	quiet := reminderStore(t)
	_, quietCar := activeCar(t, quiet, 4343)
	addExpense(t, quietCar, "2027-02-02", 5000)
	quietSender := &fakeSender{}
	quietSvc, err := New(quiet, quietSender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, err := quietSvc.CheckAll(ctx); err != nil || strings.Contains(monthlyReportSend(t, quietSender.sends), "План на следующий месяц") {
		t.Fatalf("empty month should omit the plan: %+v, %v", quietSender.sends, err)
	}

	onlyPolicy := reminderStore(t)
	_, policyCar := activeCar(t, onlyPolicy, 4444)
	if _, err := policyCar.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "РЕСО", PolicyNumber: "OSG-1", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-03-20", EndDate: "2027-03-20",
	}); err != nil {
		t.Fatal(err)
	}
	policySender := &fakeSender{}
	policySvc, err := New(onlyPolicy, policySender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, err := policySvc.CheckAll(ctx); err != nil {
		t.Fatal(err)
	}
	policyText := monthlyReportSend(t, policySender.sends)
	planAt := strings.Index(policyText, "План на следующий месяц")
	if planAt < 0 {
		t.Fatalf("missing plan in insurance-only report:\n%s", policyText)
	}
	plan := policyText[planAt:]
	if !strings.Contains(plan, "• 20.03 · ОСАГО · РЕСО") || strings.Contains(plan, "Итого") || strings.Contains(plan, "₽") || strings.Contains(plan, "Переобувка") {
		t.Fatalf("unpriced policy plan = %s", plan)
	}
}

func monthlyReportSend(t *testing.T, sends []sentReminder) string {
	t.Helper()
	var text string
	n := 0
	for _, send := range sends {
		if strings.Contains(send.text, "Итоги за") {
			text = send.text
			n++
		}
	}
	if n != 1 {
		t.Fatalf("monthly reports = %d in %+v", n, sends)
	}
	return text
}

func TestMonthlyPlanHTMLEscapesNames(t *testing.T) {
	t.Parallel()
	amount := domain.Kopecks(1240000)
	text := monthlyReportText(&store.MonthlyReport{
		Month:    time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC),
		CarName:  "Мой автомобиль",
		Current:  domain.PeriodTotals{TotalKopecks: big.NewInt(0)},
		Previous: domain.PeriodTotals{TotalKopecks: big.NewInt(0)},
		Forecast: domain.Forecast{Until: "2027-05-31", MonthlyReserveKopecks: big.NewInt(0)},
		Plan: domain.MonthlyPlan{
			AsOf: "2027-04-10", KnownKopecks: big.NewInt(1240000), UnknownCount: 1,
			Items: []domain.MonthlyPlanItem{
				{Date: "2027-03-15", End: "2027-04-20", Title: "Переобувка на летние"},
				{Date: "2027-04-12", Title: "ОСАГО · Альфа <клуб>", Amount: &amount},
			},
		},
	}, "RUB")
	for _, want := range []string{"до 20.04 · Переобувка на летние", "12.04 · ОСАГО · Альфа &lt;клуб&gt; · 12 400 ₽", "Итого по известным ценам · 12 400 ₽"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in\n%s", want, text)
		}
	}
	empty := monthlyReportText(&store.MonthlyReport{
		Month:    time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC),
		CarName:  "Мой автомобиль",
		Current:  domain.PeriodTotals{TotalKopecks: big.NewInt(0)},
		Previous: domain.PeriodTotals{TotalKopecks: big.NewInt(0)},
		Forecast: domain.Forecast{Until: "2027-05-31", MonthlyReserveKopecks: big.NewInt(0)},
		Plan:     domain.MonthlyPlan{KnownKopecks: big.NewInt(0)},
	}, "RUB")
	if strings.Contains(empty, "План на следующий месяц") {
		t.Fatalf("empty plan still rendered:\n%s", empty)
	}
}

func TestMonthlyReportHasOneClaim(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	_, car := activeCar(t, db, 1001)
	addExpense(t, car, "2028-02-01", 19900)
	// Each attempt starts after the previous claim has expired.
	for attempt := range 10 {
		now := time.Date(2028, 3, 3, 12, 2*attempt, 0, 0, time.UTC)
		start := make(chan struct{})
		var claims atomic.Int32
		var group sync.WaitGroup
		for range 6 {
			group.Go(func() {
				<-start
				report, err := car.ClaimMonthlyReport(ctx, now)
				if err != nil {
					t.Error(err)
				} else if report != nil {
					claims.Add(1)
				}
			})
		}
		close(start)
		group.Wait()
		if claims.Load() != 1 {
			t.Fatalf("attempt %d: %d workers claimed one report", attempt, claims.Load())
		}
	}
}

func TestMonthlyReportRetryAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	_, blocked := activeCar(t, db, 1001)
	scope, first := activeCar(t, db, 1002)
	if err := db.GrantWhitelist(ctx, 1002); err != nil {
		t.Fatal(err)
	}
	option, err := db.CreateCar(ctx, scope.UserID, "Вторая")
	if err != nil {
		t.Fatal(err)
	}
	second := db.ForCar(domain.CarScope{UserID: scope.UserID, CarID: option.ID})
	archivedScope, archived := activeCar(t, db, 1003)
	activeCar(t, db, 1004)
	addExpense(t, blocked, "2028-02-01", 19900)
	addExpense(t, first, "2028-02-29", 20000)
	addExpense(t, second, "2028-01-31", 90000)
	addExpense(t, second, "2028-02-01", 45000)
	addExpense(t, archived, "2028-02-01", 90000)
	if err := db.ArchiveCar(ctx, archivedScope.UserID, archivedScope.CarID); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2028, 3, 3, 12, 0, 0, 0, time.UTC)
	sender := &fakeSender{failChat: 1001}
	newService := func() *Service {
		t.Helper()
		svc, err := New(db, sender, "", func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
		return svc
	}
	if _, err := newService().CheckAll(ctx); !errors.Is(err, errSend) {
		t.Fatalf("got %v, want send error", err)
	}
	if len(sender.sends) != 3 || sender.sends[0].chatID != 1001 || sender.sends[1].chatID != 1002 || sender.sends[2].chatID != 1002 {
		t.Fatalf("unexpected recipients: %+v", sender.sends)
	}
	a, b := sender.sends[1].text, sender.sends[2].text
	if !strings.Contains(a, "200 ₽") || strings.Contains(a, "199 ₽") || strings.Contains(a, "%") ||
		!strings.Contains(a, "не хватает замеров") || !strings.Contains(b, "Вторая") ||
		!strings.Contains(b, "−450 ₽") || !strings.Contains(b, "-50%") {
		t.Fatalf("reports for the two cars:\n%s\n%s", a, b)
	}
	sender.failChat = 0
	var group sync.WaitGroup
	for range 4 {
		svc := newService()
		group.Go(func() {
			if _, err := svc.CheckAll(ctx); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if len(sender.sends) != 4 || sender.sends[3].chatID != 1001 || !strings.Contains(sender.sends[3].text, "199 ₽") {
		t.Fatalf("unexpected retries: %+v", sender.sends)
	}
	now = now.AddDate(0, 1, 0)
	if _, err := newService().CheckAll(ctx); err != nil {
		t.Fatal(err)
	}
	if len(sender.sends) != 7 || !strings.Contains(sender.sends[4].text, "март 2028") {
		t.Fatalf("unexpected next month: %+v", sender.sends)
	}
}

func TestMonthlyReportSetting(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 101)
	addExpense(t, car, "2026-12-20", 10000)
	sender := &fakeSender{}
	svc, err := New(db, sender, "", func() time.Time { return time.Date(2027, 1, 2, 11, 0, 0, 0, time.UTC) })
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		enabled bool
		sent    int
	}{{false, 0}, {true, 1}, {false, 1}, {true, 1}} {
		_, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
			MonthlyReport: &step.enabled, DueSoon: new(false), Overdue: new(false),
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.CheckAll(ctx); err != nil || len(sender.sends) != step.sent {
			t.Fatalf("monthlyReport=%t: got %+v, %v, want %d sends", step.enabled, sender.sends, err, step.sent)
		}
	}
}

type cancelOnSend struct {
	cancel context.CancelFunc
}

func (s cancelOnSend) SendReminder(context.Context, int64, string, string) (int64, error) {
	s.cancel()
	return 71, nil
}

func TestMonthlyReportRunPersistsOnShutdown(t *testing.T) {
	t.Parallel()
	db := reminderStore(t)
	_, car := activeCar(t, db, 1001)
	addExpense(t, car, "2026-12-20", 10000)
	clock := func() time.Time { return time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC) }
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	service, err := New(db, cancelOnSend{cancel}, "", clock)
	if err != nil {
		t.Fatal(err)
	}
	service.Run(ctx, time.Hour, Hours{start: 0, end: 24})
	if !errors.Is(ctx.Err(), context.Canceled) {
		t.Fatal("missing monthly report at scheduler startup")
	}
	sender := &fakeSender{}
	restarted, err := New(db, sender, "", func() time.Time { return clock().Add(time.Hour) })
	if err != nil {
		t.Fatal(err)
	}
	if _, err := restarted.CheckAll(t.Context()); err != nil || len(sender.sends) != 0 {
		t.Fatalf("restart duplicated accepted report: %+v, %v", sender.sends, err)
	}
}
