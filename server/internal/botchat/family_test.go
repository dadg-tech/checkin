package botchat

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func setupFamilyBot(t *testing.T) (*Service, botTestGarage, *fakeMessenger, domain.CarOption, domain.User) {
	t.Helper()
	ctx := t.Context()
	svc, garage, msg, _ := setupBotTest(t)
	db, ownerID := garage.account, garage.scope.UserID
	db.SetOwnerTelegramID(1)
	if err := db.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	shared, err := db.CreateCar(ctx, ownerID, "Семейная BMW")
	if err != nil {
		t.Fatal(err)
	}
	invite, _, err := db.CreateFamilyInvite(ctx, ownerID, shared.ID, "family:bot")
	if err != nil {
		t.Fatal(err)
	}
	_, payload, ok := strings.Cut(invite.WithLinks("garage_bot").URL, "?start=")
	if !ok || !strings.HasPrefix(payload, "fam_") {
		t.Fatal("expected a family invite")
	}
	gate := access.NewGate(db, access.Config{
		OwnerTelegramID: 1,
		Checker:         denyMember{},
		Now:             func() time.Time { return time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC) },
	})
	svc.SetAccess(gate)
	invitations, err := store.NewInvitations(db, 1, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	svc.SetInvitations(invitations)

	svc.HandleUpdate(ctx, textUpdate(811, 811, "/start "+payload))
	if !strings.Contains(msg.lastMessage().Text, "Семейный доступ открыт") {
		t.Fatal(msg.lastMessage().Text)
	}
	guest, err := db.UserByTelegram(ctx, 811)
	if err != nil || guest.CarLimit != 0 || guest.ActiveCarCount != 0 || guest.Access.AllowsWrite() {
		t.Fatalf("guest access = %+v, err = %v", guest, err)
	}
	return svc, garage, msg, shared, guest
}

func TestBotFamilyCarAndOwnerReadOnly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, shared, guest := setupFamilyBot(t)
	db, private := garage.account, garage.scope
	svc.HandleUpdate(ctx, textUpdate(811, 811, "/cars"))
	if !strings.Contains(msg.lastMessage().Text, shared.Name) || hasCarPickerCommand(msg.commands[811]) {
		t.Fatalf("/cars = %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, fmt.Sprintf("car:pick:%d", private.CarID)))
	if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "недоступна") {
		t.Fatalf("private car selection = %v", msg.callbacks)
	}
	if _, _, err := db.ForCar(private).SaveTelegramReading(ctx, 811, 0, 12345, "2026-12-01"); err != store.ErrNotFound {
		t.Fatalf("Telegram write to unshared car = %v", err)
	}
	svc.HandleUpdate(ctx, textUpdate(811, 811, "/invite"))
	if !strings.Contains(msg.lastMessage().Text, "могут подписчики") {
		t.Fatalf("family editor used owner's beta quota: %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, textUpdate(811, 811, "бензин 3200, 42 л, 84200 км"))
	if !strings.Contains(msg.lastMessage().Text, "Заправка записана") {
		t.Fatalf("fuel reply = %q", msg.lastMessage().Text)
	}
	var author int64
	if err := db.DB.QueryRowContext(ctx, `SELECT created_by_user_id FROM expenses WHERE car_id = ?`, shared.ID).Scan(&author); err != nil || domain.UserID(author) != guest.ID {
		t.Fatalf("created_by = %d, guest = %d, err = %v", author, guest.ID, err)
	}

	if err := db.SetWhitelist(ctx, private.UserID, false, nil); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(811, 811, "мойка 900"))
	if !strings.Contains(msg.lastMessage().Text, "только для просмотра") {
		t.Fatalf("read only reply = %q", msg.lastMessage().Text)
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM expenses WHERE car_id = ?`, shared.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expenses after read only = %d, err = %v", count, err)
	}
	if err := db.GrantWhitelist(ctx, 811); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCar(ctx, guest.ID, "Личная машина"); err != nil {
		t.Fatal(err)
	}
	if err := db.RemoveFamilyMember(ctx, private.UserID, guest.ID, shared.ID); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(811, 811, "/cars"))
	state, err := db.TelegramState(ctx, 811)
	if err != nil || state.UserID != guest.ID || state.ActiveCarID == shared.ID || state.LastExpenseID != nil {
		t.Fatalf("state after revoke = %+v, err = %v, reply = %q", state, err, msg.lastMessage().Text)
	}
	buttons := msg.lastMessage().Buttons
	if len(buttons) == 0 || len(buttons[0]) == 0 || !strings.Contains(buttons[0][0].Text, "Личная машина") {
		t.Fatalf("car choices after revoke = %+v", buttons)
	}
}

func TestBotFamilyAddressedWrites(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, shared, guest := setupFamilyBot(t)
	db, ownerID := garage.account, garage.scope.UserID
	car := db.ForCar(domain.CarScope{UserID: ownerID, CarID: shared.ID})
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.DueDate = "Масло", new("2026-12-15")
	item, err := car.CreateMaintenance(store.WithActor(ctx, ownerID), task, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	snooze := callbackCarKey(shared.ID) + ":" + domain.TaskCallback("day", item)
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, snooze))
	if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "только свои дела") {
		t.Fatalf("foreign task callback = %v", msg.callbacks)
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reminder_snoozes WHERE maintenance_item_id = ?`, item.ID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("owner's reminders snoozed by editor = %d, err = %v", count, err)
	}
	if err := db.GrantWhitelist(ctx, 811); err != nil {
		t.Fatal(err)
	}
	personal, err := db.CreateCar(ctx, guest.ID, "Личная машина")
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(811, 811, personal.Name+" мойка 900"))
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, fmt.Sprintf("car:pick:%d", personal.ID)))
	svc.HandleUpdate(ctx, textUpdate(811, 811, shared.Name+" мойка 900"))
	for _, id := range []domain.CarID{personal.ID, shared.ID} {
		if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM expenses WHERE car_id = ? AND created_by_user_id = ?`, id, guest.ID).Scan(&count); err != nil || count != 1 {
			t.Fatalf("editor's addressed expenses on car %d = %d, err = %v", id, count, err)
		}
	}
	if err := db.SetWhitelist(ctx, ownerID, false, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveChannelMember(ctx, 777, true, "2026-12-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(811, 811, shared.Name+" пробег 84500"))
	if !strings.Contains(msg.lastMessage().Text, "только для просмотра") {
		t.Fatalf("addressed write to read-only car = %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, snooze))
	if !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "только для просмотра") {
		t.Fatalf("read-only car reminder callback = %v", msg.callbacks)
	}
}

func TestBotFamilyMenuTracksSharedCars(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, _, guest := setupFamilyBot(t)
	db, owner := garage.account, garage.scope
	checkMenu := func(picker bool, updates int) {
		t.Helper()
		svc.HandleUpdate(ctx, textUpdate(811, 811, "/cars"))
		if hasCarPickerCommand(msg.commands[811]) != picker || msg.configured[811] != updates {
			t.Fatalf("menu = %+v after %d updates", msg.commands[811], msg.configured[811])
		}
	}
	checkMenu(false, 1)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "another")
	if err != nil {
		t.Fatal(err)
	}
	_, payload, _ := strings.Cut(invite.WithLinks("garage_bot").URL, "?start=")
	svc.HandleUpdate(ctx, textUpdate(811, 811, "/start "+payload))
	checkMenu(true, 2)
	if err := db.ArchiveCar(ctx, owner.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	checkMenu(false, 3)
	if err := db.UnarchiveCar(ctx, owner.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	checkMenu(true, 4)
	if err := db.RemoveFamilyMember(ctx, owner.UserID, guest.ID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	checkMenu(false, 5)
}

type denyMember struct{}

func (denyMember) Member(context.Context, int64) (bool, error) { return false, nil }

type countingMemberChecker struct {
	ownerCalls atomic.Int32
	ownerTG    int64
}

func (c *countingMemberChecker) Member(_ context.Context, telegramID int64) (bool, error) {
	if telegramID == c.ownerTG {
		c.ownerCalls.Add(1)
	}
	return false, nil
}

func TestBotFamilyEditorAuthorizeRefreshesOwner(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, _, shared, guest := setupFamilyBot(t)
	db, ownerID := garage.account, garage.scope.UserID
	if err := db.SetWhitelist(ctx, ownerID, false, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveChannelMember(ctx, 777, true, "2026-12-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	checker := &countingMemberChecker{ownerTG: 777}
	svc.SetAccess(access.NewGate(db, access.Config{
		OwnerTelegramID: 1,
		ChatID:          -10,
		TTL:             15 * time.Minute,
		Checker:         checker,
		Now:             func() time.Time { return time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC) },
	}))
	if _, err := svc.authorizeCar(ctx, guest.ID, shared.ID, store.PermRecord); !errors.Is(err, domain.ErrAccessReadOnly) {
		t.Fatalf("editor authorize error = %v, want READ_ONLY", err)
	}
	if checker.ownerCalls.Load() == 0 {
		t.Fatal("owner subscription was not refreshed on family-editor write")
	}
}
