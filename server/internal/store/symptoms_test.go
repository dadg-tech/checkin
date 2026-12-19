package store

import (
	"testing"

	"checkin/server/internal/domain"
)

func TestSymptomMigrationPreservesOtherDrafts(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 22)
	ctx := t.Context()
	car := migrationCar(t, db, 101)
	state := domain.TelegramChatState{
		ChatID: 101, UserID: car.scope.UserID, ActiveCarID: car.scope.CarID,
		Mode: domain.ChatModeClarifyExpense, DraftJSON: `{"amount":12000}`,
		MenuConfiguredAt: new("done"),
	}
	if err := db.SaveTelegramState(ctx, state); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 23); err != nil {
		t.Fatal(err)
	}
	got, err := db.TelegramState(ctx, 101)
	if err != nil || got.Mode != state.Mode || got.DraftJSON != state.DraftJSON || got.MenuConfiguredAt == nil || *got.MenuConfiguredAt != "done" {
		t.Fatalf("lost expense draft or chat settings: %+v, %v", got, err)
	}
	state.Mode = domain.ChatModeSymptom
	state.DraftJSON = `{"FileID":"audio"}`
	if err := db.SaveTelegramState(ctx, state); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 22); err != nil {
		t.Fatal(err)
	}
	got, err = db.TelegramState(ctx, 101)
	if err != nil || got.Mode != domain.ChatModeIdle || got.ActiveCarID != car.scope.CarID || got.DraftJSON != "{}" {
		t.Fatalf("downgraded state = %+v, %v", got, err)
	}
	assertMigrationForeignKeys(t, db)
}
