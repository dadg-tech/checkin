package botchat

import (
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/store"
)

func TestAccountCanReturnToBotAfterDeletion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, uploadDir := setupBotTest(t)
	oldUserID := db.scope.UserID
	time.Sleep(2 * time.Millisecond)
	registry := accountdeletion.NewRegistry()
	registry.Entries[registry.Digest(777)] = time.Now().UTC()
	report, err := db.account.ApplyAccountDeletions(ctx, registry, uploadDir)
	if err != nil || report.AccountsRemoved != 1 {
		t.Fatalf("delete account: report=%+v err=%v", report, err)
	}
	if _, err := db.account.UserByTelegram(ctx, 777); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted account still present: %v", err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	if len(msg.sent) == 0 {
		t.Fatal("bot ignored a message from a deleted Telegram ID")
	}
	if reply := msg.lastMessage(); !strings.Contains(reply.Text, "Чек-ин") {
		t.Fatalf("bot reply after re-registration = %q", reply.Text)
	}
	reopened, err := db.account.UserByTelegram(ctx, 777)
	if err != nil {
		t.Fatalf("bot did not create a fresh account: %v", err)
	}
	if reopened.ID == oldUserID {
		t.Fatal("bot reused the deleted account")
	}
	cars, err := db.account.Cars(ctx, reopened.ID)
	if err != nil || len(cars) != 1 {
		t.Fatalf("fresh bot account cars = %v (%v)", cars, err)
	}
}
