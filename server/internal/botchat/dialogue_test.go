package botchat

import (
	"context"
	"math/big"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func TestSavedExpenseMonth(t *testing.T) {
	t.Parallel()
	date := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	summary := domain.Summary{TotalKopecks: big.NewInt(1_840_050)}
	if got := savedExpenseMonth(date, summary, "RUB"); got != "Декабрь 2026 · всего 18 400,50 ₽" {
		t.Fatal(got)
	}
	summary.MonthlyNorm = &domain.MonthlyNorm{TotalKopecks: big.NewInt(2_200_000)}
	if got := savedExpenseMonth(date, summary, "RUB"); got != "Декабрь 18 400,50 из ~22 000 ₽" {
		t.Fatal(got)
	}
	summary.TotalKopecks = big.NewInt(3_240_050)
	summary.MonthlyNorm.Reason = &domain.NormReason{Category: domain.Service, TotalKopecks: big.NewInt(1_400_000)}
	if got := savedExpenseMonth(date, summary, "RUB"); got != "Выше обычного · ТО 14 000 ₽" {
		t.Fatal(got)
	}
}

func TestSavedExpenseSummaryTimeoutKeepsConfirmation(t *testing.T) {
	t.Parallel()
	svc, db, _, _ := setupBotTest(t)
	session := &chatSession{Service: svc}
	session.bindCar(domain.CarOption{ID: db.scope.CarID}, db.scope)
	session.state.ActiveCarID = db.scope.CarID
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	msg := session.expenseSaved(ctx, domain.Expense{ID: 10, Date: "2026-12-11", Category: domain.Wash, Amount: 90_000})
	if !strings.Contains(msg.Text, "Расход записан") || !strings.Contains(msg.Text, "900 ₽") ||
		strings.Contains(msg.Text, "всего") || callbackForText(msg, "Отменить запись") == "" ||
		!strings.Contains(msg.Buttons[0][0].WebAppURL, "expense=10") {
		t.Fatalf("missing confirmation or actions after timeout: %+v", msg)
	}
}

func requireSupportLink(t *testing.T, msg OutgoingMessage) {
	t.Helper()
	var matches int
	for _, row := range msg.Buttons {
		for _, b := range row {
			if b.Text == "Написать в поддержку" {
				matches++
				if b.URL != "https://t.me/checkin_test_support_bot?start=bot" || b.WebAppURL != "" || b.CallbackData != "" || b.CopyText != "" {
					t.Fatalf("expected a direct support link without garage data, got %+v", b)
				}
			}
		}
	}
	if matches != 1 {
		t.Fatalf("expected one support button, got %+v", msg.Buttons)
	}
}

func TestSupportFromHelpWithDraft(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, _, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	for _, row := range msg.lastMessage().Buttons {
		for _, b := range row {
			if b.Text == "Написать в поддержку" || strings.Contains(b.URL, "support_bot") {
				t.Fatalf("minimal overview should not show the support button: %+v", b)
			}
		}
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/add мойка"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	help := msg.lastMessage()
	requireSupportLink(t, help)
	if !strings.HasSuffix(callbackForText(help, "К черновику"), "entry:resume") {
		t.Fatal("support displaced the pending draft")
	}
}

func TestDialogueAmountThenQuestionThenCategory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 3200, 42 л, 84200 км"))

	amount := textUpdate(777, 777, "1 250,50")
	amount.Message.ID = 101
	svc.HandleUpdate(ctx, amount)
	prompt := msg.lastMessage()
	t.Log(prompt.Text)
	wash := callbackForText(prompt, "Мойка")
	if wash == "" || !strings.Contains(prompt.Text, "1 250,50 ₽") || len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatalf("expected category choice without saving the amount: %+v", prompt)
	}
	for _, question := range []string{"Сколько  потратил за месяц?", "История", "какой пробег?", "когда ТО?"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, question))
		answer := msg.lastMessage()
		t.Log(question, answer.Text)
		if callbackForText(answer, "К черновику") == "" || strings.Contains(answer.Text, "1 250,50 ₽") {
			t.Fatalf("expected a separate answer for %q: %+v", question, answer)
		}
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, wash))
	t.Log(msg.lastMessage().Text)
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, wash))
	svc.HandleUpdate(ctx, amount)
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 2 || items[0].Category != domain.Wash || items[0].Amount != 125050 || items[0].Comment != "" {
		t.Fatalf("draft changed, disappeared or saved twice: %+v", items)
	}
	var flowCount int
	if err := db.DB.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM retention_events saved
		JOIN retention_events draft USING (user_id, car_id, surface, flow_key)
		WHERE saved.event = 'expense_saved' AND saved.target = ?
		  AND draft.event = 'expense_draft_shown' AND saved.surface = 'telegram'`, strconv.FormatInt(items[0].ID, 10)).Scan(&flowCount); err != nil || flowCount != 1 {
		t.Fatalf("saved Telegram expense lost its draft correlation: count %d, err %v", flowCount, err)
	}
}

func TestDialogueMonthlyExpensesAndHistory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.clock = func() time.Time { return time.Date(2027, 1, 31, 12, 0, 0, 0, time.UTC) }
	for _, step := range []struct{ text, total string }{
		{"мойка 900 2026-12-10", "Декабрь 2026 · всего 900 ₽"},
		{"бензин 3200", "Январь 2027 · всего 3 200 ₽"},
		{"парковка 300,75", "Январь 2027 · всего 3 500,75 ₽"},
	} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, step.text))
		if !strings.Contains(msg.lastMessage().Text, step.total) {
			t.Fatalf("wanted %q after %q, got %q", step.total, step.text, msg.lastMessage().Text)
		}
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "Привет!"))
	start := msg.lastMessage()
	t.Log(start.Text)
	if !strings.Contains(start.Text, "мойка 900") || callbackForText(start, "Расходы") == "" {
		t.Fatalf("missing quick example or inline action: %+v", start)
	}
	for _, step := range []struct {
		label, want, exclude string
	}{
		{"Расходы", "3 500,75 ₽", "900 ₽"},
		{"Прошлый месяц", "900 ₽", "3 200 ₽"},
		{"Последние расходы", "300,75 ₽", "3 500,75 ₽"},
	} {
		button := callbackForText(msg.lastMessage(), step.label)
		if button == "" {
			t.Fatalf("missing %q: %+v", step.label, msg.lastMessage())
		}
		cb := callbackUpdate(777, 777, button)
		cb.CallbackQuery.Message.Message.ID = 31
		svc.HandleUpdate(ctx, cb)
		got := msg.lastMessage()
		t.Log(step.label, got.Text)
		if !got.HTML || !strings.Contains(got.Text, step.want) || strings.Contains(got.Text, step.exclude) {
			t.Fatalf("unexpected %s: %+v", step.label, got)
		}
	}
	if len(msg.edited) != 3 || msg.edited[2] != 31 || len(msg.callbacks) != 3 {
		t.Fatalf("navigation must update one card and acknowledge each tap: %+v", msg)
	}
	if summary, err := db.SummaryForPeriod(ctx, "2027-01", domain.SummaryMonth); err != nil || summary.EntryCount != 2 {
		t.Fatalf("unexpected January expenses: %+v %v", summary, err)
	}
}

func TestDialogueMileageAndMaintenance(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 84 720"))
	item := domain.NewMaintenance(domain.MaintenanceService)
	due := int64(85000)
	item.Title, item.DueOdometerKm = "Масло <ДВС> & фильтр", &due
	if _, err := db.CreateMaintenance(ctx, item, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	doc := domain.NewMaintenance(domain.MaintenanceDocument)
	date := "2026-12-10"
	doc.Title, doc.DueDate = "ОСАГО", &date
	if _, err := db.CreateMaintenance(ctx, doc, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "Пробег"))
	mileage := msg.lastMessage()
	if !strings.Contains(mileage.Text, "84\u202f720 км") || !strings.Contains(mileage.Text, "11 декабря 2026") {
		t.Fatalf("missing current mileage: %+v", mileage)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(mileage, "Ближайшие дела")))
	got := msg.lastMessage()
	t.Log(got.Text)
	for _, want := range []string{"Масло &lt;ДВС&gt; &amp; фильтр", "280 км", "ОСАГО", "10 декабря 2026", "Просрочено"} {
		if !strings.Contains(got.Text, want) {
			t.Fatalf("missing %q: %+v", want, got)
		}
	}
	if readings, err := db.Readings(ctx); err != nil || len(readings) != 1 {
		t.Fatalf("mileage query created a reading: %+v %v", readings, err)
	}
}

func TestDialogueCancelDuringDraft(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 800"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 42 л"))
	if !strings.Contains(msg.lastMessage().Text, "42 л") {
		t.Fatalf("missing volume in draft: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "отмени"))
	if !strings.Contains(msg.lastMessage().Text, "Черновик закрыт") {
		t.Fatalf("cancel should target the draft: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/undo"))
	keep := callbackForText(msg.lastMessage(), "Оставить")
	if keep == "" {
		t.Fatalf("missing non-destructive choice: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, keep))
	if len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatal("keeping the saved expense removed it")
	}
}

func TestDialogueUnavailableVoice(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, _, msg, _ := setupBotTest(t)
	voice := textUpdate(777, 777, "")
	voice.Message.Voice = &models.Voice{FileID: "voice"}
	for _, engine := range []*intake.Engine{nil, intake.NewEngine(nil, nil, nil)} {
		svc.SetIntake(engine)
		svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
		if strings.Contains(strings.ToLower(msg.lastMessage().Text), "голос") {
			t.Fatalf("advertises unavailable voice: %+v", msg.lastMessage())
		}
		svc.HandleUpdate(ctx, voice)
		if !strings.Contains(msg.lastMessage().Text, "текстом") || !strings.Contains(msg.lastMessage().Text, "мойка 900") {
			t.Fatalf("missing voice recovery: %+v", msg.lastMessage())
		}
	}
}

type transcript string

func (q transcript) Transcribe(_ context.Context, _ []byte, _ string) (string, error) {
	return string(q), nil
}

func (q transcript) RecognizeText(_ context.Context, _ []byte) (string, error) {
	return string(q), nil
}

func TestDialogueVoiceClarification(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	voice := textUpdate(777, 777, "")
	voice.Message.Voice = &models.Voice{FileID: "amount"}
	voice.Message.ID = 11
	svc.SetIntake(intake.NewEngine(nil, transcript("1 250,50"), nil))
	svc.HandleUpdate(ctx, voice)
	if callbackForText(msg.lastMessage(), "Мойка") == "" || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("voice should ask for the missing category: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка"))
	svc.HandleUpdate(ctx, voice)
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 1 || items[0].Amount != 125050 || items[0].Source != domain.Voice || items[0].Category != domain.Wash || items[0].Comment != "" {
		t.Fatalf("wrong expense after text answer to voice: %+v", items)
	}
}

func TestDialogueVoiceClarificationPreservesComment(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, transcript("купил дворники Bosch за 1500"), nil))
	voice := textUpdate(777, 777, "")
	voice.Message.Voice = &models.Voice{FileID: "wipers"}
	svc.HandleUpdate(ctx, voice)
	category := callbackForText(msg.lastMessage(), "Другое")
	if category == "" || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("voice should ask for the missing category: %+v", msg.lastMessage())
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, category))
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 1 || items[0].Amount != 150000 || items[0].Category != domain.Other || items[0].Comment != "купил дворники Bosch" {
		t.Fatalf("wrong expense after voice clarification: %+v", items)
	}
}

func TestDialogueQuestionsPreserveReceipt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, transcript("Сколько я потратила в этом месяце?"), nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 720"))
	msg.files["receipt"] = albumJPEG(0)
	photo := textUpdate(777, 777, "")
	photo.Message.Photo = []models.PhotoSize{{FileID: "receipt"}}
	svc.HandleUpdate(ctx, photo)
	oldCancel := callbackForText(msg.lastMessage(), "Отмена")
	svc.HandleUpdate(ctx, textUpdate(777, 777, "а замена масла стоит 3000?"))
	if callbackForText(msg.lastMessage(), "К черновику") == "" || len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatalf("unknown question affected the expense: %+v", msg.lastMessage())
	}
	voice := textUpdate(777, 777, "")
	voice.Message.Voice = &models.Voice{FileID: "question"}
	svc.HandleUpdate(ctx, voice)
	answer := msg.lastMessage()
	resume := callbackForText(answer, "К черновику")
	if !strings.Contains(answer.Text, "720 ₽") || resume == "" {
		t.Fatalf("voice question did not return expenses: %+v", answer)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, resume))
	if !strings.Contains(msg.lastMessage().Text, "Напишите сумму") || oldCancel == "" {
		t.Fatalf("did not return to receipt: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, oldCancel))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "парковка 150,75"))
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 2 || items[0].AttachmentCount != 1 || items[0].Amount != 15075 || items[0].Comment != "" {
		t.Fatalf("lost receipt or corrupted expense: %+v", items)
	}
	before := len(msg.sent)
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, resume))
	if len(msg.sent) != before {
		t.Fatalf("old resume button reopened the draft: %+v", msg.lastMessage())
	}
}

func TestDialogueQueriesStayOnSelectedCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 600"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "расходы"))
	oldHistory := callbackForText(msg.lastMessage(), "Последние расходы")
	if oldHistory == "" {
		t.Fatal("missing history")
	}
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	car, err := db.account.CreateCar(ctx, db.scope.UserID, "Mini <S> & Co")
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), car.Name)))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "расходы"))
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "Mini &lt;S&gt; &amp; Co") || strings.Contains(card.Text, "600 ₽") {
		t.Fatalf("second car summary leaked or unescaped data: %+v", card)
	}
	before := len(msg.sent)
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, oldHistory))
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, oldHistory))
	if len(msg.sent) != before {
		t.Fatal("stale car or foreign account opened a history card")
	}
}
