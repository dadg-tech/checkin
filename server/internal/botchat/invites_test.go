package botchat

import (
	"context"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func TestCheckInEntryGuidance(t *testing.T) {
	t.Parallel()
	for _, text := range []string{accessRequiredText, readOnlyText} {
		if !strings.Contains(text, "DADG Garage") || !strings.Contains(text, "/start") ||
			strings.Contains(text, "https://") || len([]rune(text)) > 200 {
			t.Fatal(text)
		}
	}
}

func TestReadOnlyBotDoesNotSave(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	bot, db, msg, _ := setupBotTest(t)
	gate := access.NewGate(db.account, access.Config{TributeURL: "https://tribute.example/join", OwnerTelegramID: 1})
	bot.SetAccess(gate)
	bot.HandleUpdate(ctx, textUpdate(777, 777, "мойка 300"))
	requireSupportLink(t, msg.lastMessage())
	if !strings.Contains(msg.lastMessage().Text, "DADG Garage") || strings.Contains(msg.lastMessage().Text, "https://tribute.example/join") {
		t.Fatal(msg.lastMessage().Text)
	}
	var expenses int
	if err := db.account.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM expenses`).Scan(&expenses); err != nil || expenses != 0 {
		t.Fatalf("expenses = %d, %v", expenses, err)
	}
}

func TestInviteViaPrivateChat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	bot, db, msg, _ := setupBotTest(t)
	invites, err := store.NewInvitations(db.account, 777, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	bot.SetInvitations(invites)
	bot.HandleUpdate(ctx, textUpdate(888, 888, "мойка 300"))
	requireSupportLink(t, msg.lastMessage())
	if msg.lastMessage().Text != store.BetaClosedMessage {
		t.Fatal(msg.lastMessage().Text)
	}
	bot.HandleUpdate(ctx, textUpdate(777, 777, "/invite"))
	_, payload, ok := strings.Cut(msg.lastMessage().Text, "https://t.me/garage_bot?start=")
	if !ok || !strings.Contains(msg.lastMessage().Text, "№1") {
		t.Fatal(msg.lastMessage().Text)
	}
	start := "/start " + strings.Fields(payload)[0]
	bot.HandleUpdate(ctx, textUpdate(888, 888, start))
	if !strings.Contains(msg.lastMessage().Text, "есть доступ") || len(msg.lastMessage().Buttons) == 0 {
		t.Fatal(msg.lastMessage())
	}
	bot.HandleUpdate(ctx, textUpdate(999, 999, start))
	requireSupportLink(t, msg.lastMessage())
	if !strings.Contains(msg.lastMessage().Text, "уже использовано") {
		t.Fatal(msg.lastMessage())
	}
	bot.HandleUpdate(ctx, textUpdate(888, 888, "/invite"))
	if !strings.Contains(msg.lastMessage().Text, "могут подписчики") {
		t.Fatal(msg.lastMessage())
	}
}

type botSubscription bool

func (b *botSubscription) Member(context.Context, int64) (bool, error) { return bool(*b), nil }

func TestBotSubscriptionExpiresAndRestores(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	bot, db, msg, _ := setupBotTest(t)
	member := botSubscription(true)
	bot.SetAccess(access.NewGate(db.account, access.Config{
		ChatID: -10, Checker: &member, TributeURL: "https://example.org/tribute",
	}))
	send := func(text string) OutgoingMessage {
		bot.HandleUpdate(ctx, textUpdate(777, 777, text))
		return msg.lastMessage()
	}
	undo := callbackForText(send("мойка 300"), "Отменить запись")
	if undo == "" {
		t.Fatalf("missing undo action: %+v", msg.lastMessage())
	}
	send("/add бензин")
	before, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.Mode == domain.ChatModeIdle {
		t.Fatalf("draft before expiry: %+v, %v", before, err)
	}
	member = false
	bot.HandleUpdate(ctx, &models.Update{ChatMember: &models.ChatMemberUpdated{
		Chat: models.Chat{ID: -10},
		NewChatMember: models.ChatMember{Type: models.ChatMemberTypeLeft,
			Left: &models.ChatMemberLeft{User: &models.User{ID: 777}}},
	}})
	for _, text := range []string{"500", "/undo", "/invite", "пробег 30000", "напомни завтра заменить масло"} {
		if got := send(text).Text; !strings.Contains(got, "только для просмотра") {
			t.Fatalf("blocked %q = %q", text, got)
		}
	}
	key := callbackCarKey(db.scope.CarID) + ":"
	bot.HandleUpdate(ctx, callbackUpdate(777, 777, undo))
	if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[0], "только для просмотра") {
		t.Fatalf("expired undo button: %v", msg.callbacks)
	}
	if got := send("последние расходы").Text; !strings.Contains(got, "300") {
		t.Fatalf("history: %q", got)
	}
	bot.HandleUpdate(ctx, callbackUpdate(777, 777, key+"view:month"))
	if got := msg.lastMessage().Text; !strings.Contains(got, "за месяц") || !strings.Contains(got, "300") {
		t.Fatalf("view callback: %q", got)
	}
	card := send("/start")
	if !strings.Contains(card.Text, "DADG Garage") || strings.Contains(card.Text, "https://example.org/tribute") {
		t.Fatalf("missing renewal: %+v", card)
	}
	if callbackForText(card, "Добавить расход") != "" || callbackForText(card, "К черновику") != "" ||
		slices.ContainsFunc(msg.commands[777], func(cmd models.BotCommand) bool { return cmd.Command == commandAdd }) {
		t.Fatalf("edit action after expiry: %+v, %+v", card, msg.commands[777])
	}
	after, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.Mode != after.Mode || before.DraftJSON != after.DraftJSON {
		t.Fatalf("read-only interaction changed draft: %+v %v", after, err)
	}
	member = true
	send("/start") // A delayed join event must not lock the renewed account.
	send("500")
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 2 {
		t.Fatalf("after renewal: %+v %v", expenses, err)
	}
}

func TestInviteQuotaBelongsToSubscriber(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	bot, db, msg, _ := setupBotTest(t)
	invites, err := store.NewInvitations(db.account, 1, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	bot.SetInvitations(invites)
	bot.SetAccess(access.NewGate(db.account, access.Config{ChatID: -10, Checker: denyMember{}}))
	invite := func(id int) string {
		update := textUpdate(777, 777, "/invite")
		update.Message.ID = id
		bot.HandleUpdate(ctx, update)
		return msg.lastMessage().Text
	}
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	if text := invite(1); !strings.Contains(text, "могут подписчики") {
		t.Fatalf("whitelist issued invite: %s", text)
	}
	if slices.ContainsFunc(msg.commands[777], func(cmd models.BotCommand) bool { return cmd.Command == commandInvite }) {
		t.Fatalf("whitelist menu: %+v", msg.commands[777])
	}
	if err := db.account.SetWhitelist(ctx, db.scope.UserID, false, nil); err != nil {
		t.Fatal(err)
	}
	bot.HandleUpdate(ctx, &models.Update{ChatMember: &models.ChatMemberUpdated{
		Chat: models.Chat{ID: -10},
		NewChatMember: models.ChatMember{Type: models.ChatMemberTypeMember,
			Member: &models.ChatMemberMember{User: &models.User{ID: 777}}},
	}})
	first := invite(2)
	if !slices.ContainsFunc(msg.commands[777], func(cmd models.BotCommand) bool { return cmd.Command == commandInvite }) {
		t.Fatalf("subscriber menu: %+v", msg.commands[777])
	}
	if !strings.Contains(first, "1 из 2") || invite(2) != first {
		t.Fatalf("first invite and retry: %s", first)
	}
	links, err := invites.List(ctx, db.scope.UserID)
	if err != nil || len(links) != 1 {
		t.Fatalf("invites: %+v, %v", links, err)
	}
	if err := db.account.RevokeInvite(ctx, links[0].ID); err != nil {
		t.Fatal(err)
	}
	if text := invite(3); !strings.Contains(text, "0 из 2") {
		t.Fatalf("refunded invitation: %s", text)
	}
	if text := invite(4); !strings.Contains(text, "закончились") {
		t.Fatalf("third invitation: %s", text)
	}
}
