package botchat

import (
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestInboundEmailDraftNotificationAndCallbacks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	now := svc.clock()
	if _, err := db.account.IssueInboundEmailAlias(ctx, db.scope, "chk-test", now); err != nil {
		t.Fatal(err)
	}
	liters := int64(42500)
	draft, created, err := db.account.CreateInboundEmailDraft(ctx, store.InboundEmailDraftInput{
		CarID: db.scope.CarID, UserID: db.scope.UserID, LocalPart: "chk-test", Fingerprint: "f1",
		Date: "2026-12-10", AmountKopecks: 255050, Category: domain.Fuel,
		Merchant: "Лукойл", LitersMilli: &liters, Comment: "Яндекс Заправки", SourceLabel: "Яндекс Заправки",
	}, now)
	if err != nil || !created || draft.CallbackToken == "" {
		t.Fatalf("create draft: %+v, %v", draft, err)
	}
	notifier := NewInboundEmailNotifier(messenger)
	if err := notifier.NotifyInboundEmailDraft(ctx, 777, db.scope.CarID, "Авто", draft); err != nil {
		t.Fatal(err)
	}
	card := messenger.lastMessage()
	if !strings.Contains(card.Text, "Новый чек по почте") || !strings.Contains(card.Text, "2 550,50") {
		t.Fatalf("unexpected notice: %+v", card)
	}
	saveData := callbackForText(card, "Сохранить")
	hideData := callbackForText(card, "Скрыть")
	if saveData == "" || hideData == "" || !strings.HasSuffix(saveData, ":"+draft.CallbackToken) ||
		!strings.HasSuffix(hideData, ":"+draft.CallbackToken) {
		t.Fatalf("missing token buttons: %+v", card.Buttons)
	}

	// An old numeric callback must not touch a draft.
	numeric := fmt.Sprintf("%s:ied_save:%d", callbackCarKey(db.scope.CarID), draft.ID)
	cb := callbackUpdate(777, 777, numeric)
	cb.CallbackQuery.Message.Message.ID = 55
	svc.HandleUpdate(ctx, cb)
	if len(messenger.callbacks) == 0 || !strings.Contains(messenger.callbacks[len(messenger.callbacks)-1], "недоступна") {
		t.Fatalf("numeric callback answer = %v", messenger.callbacks)
	}
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 0 {
		t.Fatalf("numeric callback saved a draft: %+v", expenses)
	}

	cb = callbackUpdate(777, 777, saveData)
	cb.CallbackQuery.Message.Message.ID = 55
	svc.HandleUpdate(ctx, cb)
	expenses := readBotExpenses(t, db.CarStore)
	if len(expenses) != 1 || expenses[0].Amount != 255050 || expenses[0].Date != "2026-12-10" ||
		expenses[0].Category != domain.Fuel || expenses[0].LitersML == nil || *expenses[0].LitersML != 42500 ||
		expenses[0].TankStatus != domain.TankUnknown || expenses[0].IsFullTank {
		t.Fatalf("saved expenses = %+v", expenses)
	}
	if !strings.Contains(messenger.lastMessage().Text, "Заправка записана") {
		t.Fatalf("unexpected save reply: %q", messenger.lastMessage().Text)
	}

	// Tapping save again is harmless and does not duplicate the expense.
	cb = callbackUpdate(777, 777, saveData)
	cb.CallbackQuery.Message.Message.ID = 55
	svc.HandleUpdate(ctx, cb)
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 1 {
		t.Fatalf("duplicate expense after replay: %+v", expenses)
	}

	second, created, err := db.account.CreateInboundEmailDraft(ctx, store.InboundEmailDraftInput{
		CarID: db.scope.CarID, UserID: db.scope.UserID, LocalPart: "chk-test", Fingerprint: "f2",
		Date: "2026-12-11", AmountKopecks: 90000, Category: domain.Wash,
		Merchant: "Мойка", Comment: "Мойка", SourceLabel: "Платформа ОФД",
	}, now)
	if err != nil || !created || second.CallbackToken == draft.CallbackToken {
		t.Fatalf("second draft: %+v, %v", second, err)
	}
	if err := notifier.NotifyInboundEmailDraft(ctx, 777, db.scope.CarID, "Авто", second); err != nil {
		t.Fatal(err)
	}
	hideData = callbackForText(messenger.lastMessage(), "Скрыть")
	cb = callbackUpdate(777, 777, hideData)
	cb.CallbackQuery.Message.Message.ID = 56
	svc.HandleUpdate(ctx, cb)
	if !strings.Contains(messenger.lastMessage().Text, "Чек скрыт") {
		t.Fatalf("unexpected hide reply: %q", messenger.lastMessage().Text)
	}
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 1 {
		t.Fatalf("dismissed draft created an expense: %+v", expenses)
	}
	pending, err := db.InboundEmailDrafts(store.WithActor(ctx, db.scope.UserID))
	if err != nil || len(pending) != 0 {
		t.Fatalf("pending drafts after hide = %+v, %v", pending, err)
	}
}

func TestInboundDraftNoticeBankHeading(t *testing.T) {
	t.Parallel()
	bank := store.InboundEmailDraft{
		Date: "2026-12-10", AmountKopecks: 235040, Category: domain.Fuel,
		Merchant: "Татнефть", SourceLabel: "Уведомление банка",
	}
	text := inboundDraftNotice("Авто", bank)
	if !strings.Contains(text, "Покупка из банка") || strings.Contains(text, "Новый чек по почте") || !strings.Contains(text, "2 350,40") {
		t.Fatalf("unexpected bank notice: %q", text)
	}
	receipt := bank
	receipt.SourceLabel = "Платформа ОФД"
	text = inboundDraftNotice("Авто", receipt)
	if !strings.Contains(text, "Новый чек по почте") || strings.Contains(text, "Покупка из банка") {
		t.Fatalf("unexpected email notice: %q", text)
	}
}

func TestInboundDraftCallbackUsesDraftCarPermissions(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, shared, guest := setupFamilyBot(t)
	db, ownerID := garage.account, garage.scope.UserID
	if err := db.GrantWhitelist(ctx, 811); err != nil {
		t.Fatal(err)
	}
	personal, err := db.CreateCar(ctx, guest.ID, "Личная машина")
	if err != nil {
		t.Fatal(err)
	}
	scope := domain.CarScope{UserID: guest.ID, CarID: personal.ID}
	now := svc.clock()
	if _, err := db.IssueInboundEmailAlias(ctx, scope, "chk-personal", now); err != nil {
		t.Fatal(err)
	}
	draft, created, err := db.CreateInboundEmailDraft(ctx, store.InboundEmailDraftInput{
		CarID: personal.ID, UserID: guest.ID, LocalPart: "chk-personal", Fingerprint: "personal-f1",
		Date: "2026-12-10", AmountKopecks: 90000, Category: domain.Wash, Merchant: "Мойка",
	}, now)
	if err != nil || !created {
		t.Fatalf("create personal draft: %+v, %v", draft, err)
	}
	// Select the shared family car while its owner is writable, then make that
	// owner read-only. The selected car becomes read-only, but the draft belongs
	// to the guest's writable personal car.
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, fmt.Sprintf("car:pick:%d", shared.ID)))
	if state, err := db.TelegramState(ctx, 811); err != nil || state.ActiveCarID != shared.ID {
		t.Fatalf("active car = %+v, %v", state, err)
	}
	if err := db.SetWhitelist(ctx, ownerID, false, nil); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, fmt.Sprintf("%s:ied_hide:%s", callbackCarKey(personal.ID), draft.CallbackToken)))
	if !strings.Contains(msg.lastMessage().Text, "Чек скрыт") {
		t.Fatalf("hide on writable draft car while another car is read-only = %q, answer %v", msg.lastMessage().Text, msg.callbacks)
	}
	pending, err := db.ForCar(scope).InboundEmailDrafts(ctx)
	if err != nil || len(pending) != 0 {
		t.Fatalf("pending after hide = %+v, %v", pending, err)
	}
}
