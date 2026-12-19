package botchat

import (
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"github.com/go-telegram/bot/models"
)

func notificationCallback(msg OutgoingMessage, suffix string) string {
	for _, row := range msg.Buttons {
		for _, button := range row {
			if strings.HasSuffix(button.CallbackData, suffix) {
				return button.CallbackData
			}
		}
	}
	return ""
}

func notificationButtonText(msg OutgoingMessage, callback string) string {
	for _, row := range msg.Buttons {
		for _, button := range row {
			if button.CallbackData == callback {
				return button.Text
			}
		}
	}
	return ""
}

func requireNotifications(t *testing.T, db botTestGarage, want domain.NotificationSettings) {
	t.Helper()
	user, err := db.account.UserByTelegram(t.Context(), 777)
	if err != nil || user.Notifications != want {
		t.Fatalf("notifications = %+v, want %+v (err %v)", user.Notifications, want, err)
	}
}

func seedAllNotifications(t *testing.T, db botTestGarage) {
	t.Helper()
	if _, err := db.account.UpdateNotifications(t.Context(), db.scope.UserID, domain.NotificationSettingsPatch{
		DueSoon: new(true), Overdue: new(true), MonthlyReport: new(true), WeeklyDigest: new(true), MissedFuel: new(true),
	}); err != nil {
		t.Fatal(err)
	}
}

var (
	allNotificationsOn  = domain.NotificationSettings{DueSoon: true, Overdue: true, MonthlyReport: true, WeeklyDigest: true, MissedFuel: true}
	allNotificationsOff = domain.NotificationSettings{}
	coreNotifications   = domain.NotificationSettings{DueSoon: true, Overdue: true, MonthlyReport: true, WeeklyDigest: true}
)

func TestNotificationsCommandTogglesOptionsInPlace(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	seedAllNotifications(t, db)

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/notifications"))
	card := msg.lastMessage()
	if !card.HTML || !strings.Contains(card.Text, "🔔 <b>Уведомления</b>") ||
		!strings.Contains(card.Text, "• Ближайшие сроки — <b>вкл</b>") ||
		!strings.Contains(card.Text, "• Подсказки о заправках — <b>вкл</b>") ||
		!strings.Contains(card.Text, "Действует для всех машин в гараже.") {
		t.Fatalf("unexpected notifications card: %+v", card)
	}
	if got := notificationCallback(card, ":set:dueSoon:0"); got != "notif:set:dueSoon:0" {
		t.Fatalf("set-off callback = %q, buttons = %+v", got, card.Buttons)
	}
	if got := notificationButtonText(card, "notif:set:dueSoon:0"); got != "✓ Ближайшие сроки" {
		t.Fatalf("enabled toggle label = %q", got)
	}
	if got := notificationCallback(card, ":all:off"); got != "notif:all:off" {
		t.Fatalf("all-off callback = %q", got)
	}
	if got := notificationButtonText(card, "notif:all:off"); got != "Отключить автоматические" {
		t.Fatalf("all-off label = %q", got)
	}
	// Two compact toggle buttons per row.
	if len(card.Buttons) != 4 || len(card.Buttons[0]) != 2 || len(card.Buttons[1]) != 2 || len(card.Buttons[2]) != 1 {
		t.Fatalf("expected five toggles and one action row: %+v", card.Buttons)
	}

	turnOff := callbackUpdate(777, 777, "notif:set:dueSoon:0")
	turnOff.CallbackQuery.Message.Message.ID = 50
	svc.HandleUpdate(ctx, turnOff)
	edited := msg.lastMessage()
	if len(msg.edited) == 0 || msg.edited[len(msg.edited)-1] != 50 {
		t.Fatalf("expected in-place edit, edited=%v", msg.edited)
	}
	if !edited.HTML || !strings.Contains(edited.Text, "• Ближайшие сроки — <b>выкл</b>") ||
		notificationButtonText(edited, "notif:set:dueSoon:1") != "○ Ближайшие сроки" {
		t.Fatalf("unexpected toggled card: %+v", edited)
	}
	requireNotifications(t, db, domain.NotificationSettings{Overdue: true, MonthlyReport: true, WeeklyDigest: true, MissedFuel: true})

	// Replaying the same off callback is idempotent and must not re-enable.
	svc.HandleUpdate(ctx, turnOff)
	requireNotifications(t, db, domain.NotificationSettings{Overdue: true, MonthlyReport: true, WeeklyDigest: true, MissedFuel: true})

	turnOn := callbackUpdate(777, 777, "notif:set:dueSoon:1")
	turnOn.CallbackQuery.Message.Message.ID = 50
	svc.HandleUpdate(ctx, turnOn)
	requireNotifications(t, db, allNotificationsOn)
	if !strings.Contains(msg.lastMessage().Text, "• Ближайшие сроки — <b>вкл</b>") {
		t.Fatalf("set-on did not turn back on: %+v", msg.lastMessage())
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, "notif:set:weeklyDigest:0"))
	want := allNotificationsOn
	want.WeeklyDigest = false
	requireNotifications(t, db, want)
	if notificationCallback(msg.lastMessage(), ":set:weeklyDigest:1") != "notif:set:weeklyDigest:1" {
		t.Fatalf("weekly digest toggle missing: %+v", msg.lastMessage())
	}

	for _, text := range []string{"/notify", "уведомления", "настройки уведомлений"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, text))
		if !msg.lastMessage().HTML || !strings.Contains(msg.lastMessage().Text, "Уведомления") || len(msg.lastMessage().Buttons) == 0 {
			t.Fatalf("notification command %q did not open card: %+v", text, msg.lastMessage())
		}
	}
}

func TestNotificationMuteAndUnmuteCommands(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	seedAllNotifications(t, db)

	for _, tc := range []struct {
		text string
		want domain.NotificationSettings
		note string
	}{
		{"/mute", allNotificationsOff, "Автоматические уведомления отключены."},
		{"включи уведомления", coreNotifications, "Основные уведомления включены."},
		{"отключи уведомления", allNotificationsOff, "Автоматические уведомления отключены."},
		{"/unmute", coreNotifications, "Основные уведомления включены."},
		{"выключи уведомления", allNotificationsOff, "Автоматические уведомления отключены."},
		{"тихий режим", allNotificationsOff, "Автоматические уведомления отключены."},
		{"без уведомлений", allNotificationsOff, "Автоматические уведомления отключены."},
		{"включи уведомления", coreNotifications, "Основные уведомления включены."},
	} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, tc.text))
		requireNotifications(t, db, tc.want)
		card := msg.lastMessage()
		if !card.HTML || !strings.Contains(card.Text, tc.note) {
			t.Fatalf("%q card = %+v", tc.text, card)
		}
	}
}

func TestNotificationCallbacksIgnoreCarScopeAndKeepDrafts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	seedAllNotifications(t, db)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	second, err := db.account.CreateCar(ctx, db.scope.UserID, "Вторая")
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, "car:pick:"+strconv.FormatInt(int64(second.ID), 10)))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/add бензин 42 л"))
	before, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.Mode != domain.ChatModeClarifyExpense || before.ActiveCarID != second.ID {
		t.Fatalf("missing draft on second car: %+v, %v", before, err)
	}
	requireDraftIntact := func() {
		t.Helper()
		after, err := db.account.TelegramState(ctx, 777)
		if err != nil || after.Mode != before.Mode || after.DraftJSON != before.DraftJSON || after.ActiveCarID != before.ActiveCarID {
			t.Fatalf("notification callback changed draft: before=%+v after=%+v err=%v", before, after, err)
		}
	}
	tap := func(data string) OutgoingMessage {
		t.Helper()
		update := callbackUpdate(777, 777, data)
		update.CallbackQuery.Message.Message.ID = 77
		svc.HandleUpdate(ctx, update)
		requireDraftIntact()
		return msg.lastMessage()
	}

	off := tap("notif:off:missedFuel")
	if !off.HTML || !strings.Contains(off.Text, "Подсказки о заправках отключены") ||
		!strings.Contains(off.Text, "Вернуть можно в /notifications") ||
		callbackForText(off, "Уведомления") != "notif:menu" {
		t.Fatalf("unexpected missed-fuel off confirmation: %+v", off)
	}
	requireNotifications(t, db, domain.NotificationSettings{DueSoon: true, Overdue: true, MonthlyReport: true, WeeklyDigest: true})

	allOff := tap("notif:all:off")
	if !allOff.HTML || !strings.Contains(allOff.Text, "Автоматические уведомления отключены.") ||
		notificationButtonText(allOff, "notif:core:on") != "Включить основные" ||
		notificationCallback(allOff, ":core:on") != "notif:core:on" {
		t.Fatalf("unexpected all-off card: %+v", allOff)
	}
	requireNotifications(t, db, allNotificationsOff)

	core := tap("notif:core:on")
	if !core.HTML || !strings.Contains(core.Text, "Основные уведомления включены.") {
		t.Fatalf("unexpected core-on card: %+v", core)
	}
	requireNotifications(t, db, coreNotifications)

	editedBefore := len(msg.edited)
	menu := tap("notif:menu")
	if len(msg.edited) != editedBefore {
		t.Fatalf("notif:menu must send a new settings card instead of overwriting the source message: edited=%v", msg.edited)
	}
	if !menu.HTML || notificationCallback(menu, ":set:missedFuel:1") != "notif:set:missedFuel:1" ||
		notificationCallback(menu, ":all:off") != "notif:all:off" {
		t.Fatalf("unexpected menu card: %+v", menu)
	}
	if strings.Contains(menu.Text, "c"+strconv.FormatInt(int64(second.ID), 36)+":notif:") {
		t.Fatalf("notification callback was car-prefixed: %+v", menu.Buttons)
	}
}

func TestNotificationCommandsBypassEstimateAndMissedFuelDrafts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	seedAllNotifications(t, db)

	// Active estimate draft stays intact when /mute or phrase is sent.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/estimate"))
	estState, err := db.account.TelegramState(ctx, 777)
	if err != nil || estState.DraftJSON != estimatePrompt {
		t.Fatalf("expected awaiting estimate state, got %+v, %v", estState, err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "отключи уведомления"))
	requireNotifications(t, db, allNotificationsOff)
	afterEst, err := db.account.TelegramState(ctx, 777)
	if err != nil || afterEst.Mode != estState.Mode || afterEst.DraftJSON != estState.DraftJSON {
		t.Fatalf("notification phrase clobbered estimate draft: before=%+v after=%+v", estState, afterEst)
	}
	if !strings.Contains(msg.lastMessage().Text, "Уведомления") {
		t.Fatalf("expected notifications reply, got %+v", msg.lastMessage())
	}

	// Active missed-fuel amount draft stays intact when /unmute is sent.
	fuelState := domain.TelegramChatState{
		ChatID:      777,
		UserID:      db.scope.UserID,
		ActiveCarID: db.scope.CarID,
		Mode:        domain.ChatModeClarifyExpense,
		DraftJSON:   `{"carId":1,"reminderId":9,"promptMessageId":42}`,
	}
	if err := db.account.SaveTelegramState(ctx, fuelState); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/unmute"))
	requireNotifications(t, db, coreNotifications)
	afterFuel, err := db.account.TelegramState(ctx, 777)
	if err != nil || afterFuel.Mode != fuelState.Mode || afterFuel.DraftJSON != fuelState.DraftJSON {
		t.Fatalf("/unmute clobbered missed-fuel draft: before=%+v after=%+v", fuelState, afterFuel)
	}
}

func TestExistingChatRefreshesMenuForNewVersion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if _, err := db.account.DB.ExecContext(ctx, `
		INSERT INTO telegram_chat_state (chat_id, user_id, active_car_id, mode, draft_json, updated_at, menu_configured_at)
		VALUES (777, ?, ?, 'idle', '{}', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')
		ON CONFLICT (chat_id) DO UPDATE SET menu_configured_at = '2026-12-01T00:00:00Z'`,
		db.scope.UserID, db.scope.CarID); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	if msg.configured[777] != 1 {
		t.Fatalf("expected legacy menu marker to reconfigure once, configured=%d", msg.configured[777])
	}
	foundNotif := false
	for _, cmd := range msg.commands[777] {
		if cmd.Command == commandNotifications {
			foundNotif = true
		}
	}
	if !foundNotif {
		t.Fatalf("refreshed menu missing /notifications: %+v", msg.commands[777])
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	if msg.configured[777] != 1 {
		t.Fatalf("versioned menu marker should not reconfigure again, configured=%d", msg.configured[777])
	}
}

func TestReadOnlyAccountCannotChangeNotifications(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	member := botSubscription(true)
	svc.SetAccess(access.NewGate(db.account, access.Config{ChatID: -10, Checker: &member}))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/notifications"))
	member = false
	svc.HandleUpdate(ctx, &models.Update{ChatMember: &models.ChatMemberUpdated{
		Chat: models.Chat{ID: -10},
		NewChatMember: models.ChatMember{Type: models.ChatMemberTypeLeft,
			Left: &models.ChatMemberLeft{User: &models.User{ID: 777}}},
	}})
	before, err := db.account.UserByTelegram(ctx, 777)
	if err != nil {
		t.Fatal(err)
	}

	for _, text := range []string{"/mute", "/unmute", "отключи уведомления", "включи уведомления"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, text))
		if got := msg.lastMessage().Text; !strings.Contains(got, "только для просмотра") {
			t.Fatalf("read-only %q reply = %q", text, got)
		}
		requireNotifications(t, db, before.Notifications)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/notifications"))
	card := msg.lastMessage()
	if !card.HTML || !strings.Contains(card.Text, "только для просмотра") || len(card.Buttons) != 0 {
		t.Fatalf("read-only notifications card = %+v", card)
	}
	sentBefore := len(msg.sent)
	menuTap := callbackUpdate(777, 777, "notif:menu")
	menuTap.CallbackQuery.Message.Message.ID = 88
	svc.HandleUpdate(ctx, menuTap)
	if len(msg.sent) != sentBefore+1 || len(msg.lastMessage().Buttons) != 0 || !strings.Contains(msg.lastMessage().Text, "только для просмотра") {
		t.Fatalf("read-only notif:menu should send a read-only status card: %+v", msg.lastMessage())
	}
	sentBefore = len(msg.sent)
	for _, data := range []string{"notif:set:dueSoon:0", "notif:all:off", "notif:core:on", "notif:off:missedFuel"} {
		update := callbackUpdate(777, 777, data)
		update.CallbackQuery.Message.Message.ID = 88
		svc.HandleUpdate(ctx, update)
		if len(msg.sent) != sentBefore {
			t.Fatalf("read-only callback %q mutated the card: %+v", data, msg.sent[sentBefore:])
		}
		if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "только для просмотра") {
			t.Fatalf("read-only callback %q answer = %v", data, msg.callbacks)
		}
		requireNotifications(t, db, before.Notifications)
	}
}

func TestMinimalStartAndHelp(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, _, msg, _ := setupBotTest(t)

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	overview := msg.lastMessage()
	for _, row := range overview.Buttons {
		for _, button := range row {
			if button.Text == "Проверить смету" || button.Text == "Написать в поддержку" {
				t.Fatalf("overview still has a removed button: %+v", overview.Buttons)
			}
		}
	}
	if callbackForText(overview, "Уведомления") != "notif:menu" {
		t.Fatalf("overview lacks notifications button: %+v", overview.Buttons)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	help := msg.lastMessage()
	requireSupportLink(t, help)
	if callbackForText(help, "Уведомления") != "notif:menu" {
		t.Fatalf("help lacks notifications button: %+v", help.Buttons)
	}
	if !strings.Contains(help.Text, "Записать") || !strings.Contains(help.Text, "Спросить или напомнить") ||
		!strings.Contains(help.Text, "<code>мойка 900</code>") {
		t.Fatalf("help is missing core commands: %q", help.Text)
	}
	if len([]rune(help.Text)) > 1200 || len(strings.Split(help.Text, "\n")) > 20 {
		t.Fatalf("help is too long (%d runes, %d lines): %q", len([]rune(help.Text)), len(strings.Split(help.Text, "\n")), help.Text)
	}
}

func TestFormattedCardsEscapeCarNamesAndComments(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	car, err := db.account.CreateCar(ctx, db.scope.UserID, "BMW <M5> & Co")
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, "car:pick:"+strconv.FormatInt(int64(car.ID), 10)))
	selected := msg.lastMessage()
	if !selected.HTML || !strings.Contains(selected.Text, "BMW &lt;M5&gt; &amp; Co") || strings.Contains(selected.Text, "<M5>") {
		t.Fatalf("car selection did not escape car name: %+v", selected)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	overview := msg.lastMessage()
	if !overview.HTML || !strings.Contains(overview.Text, "BMW &lt;M5&gt; &amp; Co") || strings.Contains(overview.Text, "<M5>") {
		t.Fatalf("overview did not escape car name: %+v", overview)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/add мойка 900 <b>мойка & воск</b>"))
	saved := msg.lastMessage()
	if !saved.HTML || !strings.Contains(saved.Text, "&lt;b&gt;") || !strings.Contains(saved.Text, "&amp;") ||
		strings.Contains(saved.Text, "<b>мойка &") {
		t.Fatalf("expense card did not escape comment: %+v", saved)
	}
}
