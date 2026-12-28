package store

import (
	"errors"
	"fmt"
	"slices"
	"sync"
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

func TestSymptomMediaMigrationUpDown(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 134)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatalf("down to 134: %v", err)
	}
	for _, query := range []string{
		"SELECT ambient_temp_c FROM symptoms LIMIT 1",
		"SELECT driving_conditions_json FROM symptoms LIMIT 1",
		"SELECT id FROM symptom_attachments LIMIT 1",
	} {
		if _, err := db.DB.ExecContext(ctx, query); err == nil {
			t.Fatalf("query unexpectedly succeeded before up: %s", query)
		}
	}
	car := migrationCar(t, db, 99137)
	legacyID := migrationValue[int64](t, db,
		`INSERT INTO symptoms (car_id, recorded_date, note) VALUES (?, '2026-12-01', 'Старая запись') RETURNING id`,
		car.scope.CarID)
	if _, err := provider.UpTo(ctx, 137); err != nil {
		t.Fatalf("up to 137: %v", err)
	}
	if count := migrationValue[int](t, db,
		`SELECT COUNT(*) FROM symptoms WHERE id = ? AND ambient_temp_c IS NULL AND driving_conditions_json = '[]'`,
		legacyID); count != 1 {
		t.Fatal("legacy symptom did not receive nullable ambient temperature and empty driving conditions")
	}
	// The existing media CHECK constraint must remain enforced.
	if _, err := db.DB.ExecContext(ctx,
		`INSERT INTO symptoms (car_id, recorded_date, note, content_type) VALUES (?, '2026-12-02', 'bad', 'audio/ogg')`,
		car.scope.CarID); err == nil {
		t.Fatal("symptoms accepted content_type without file_path")
	}
	if _, err := db.DB.ExecContext(ctx,
		`INSERT INTO symptoms (car_id, recorded_date, note, file_path) VALUES (?, '2026-12-02', 'bad', 'users/1/cars/1/symptoms/a.ogg')`,
		car.scope.CarID); err == nil {
		t.Fatal("symptoms accepted file_path without content_type")
	}
	migrationExec(t, db,
		`UPDATE symptoms SET ambient_temp_c = -14, driving_conditions_json = '["cold_start","bumps"]' WHERE id = ?`,
		legacyID)
	digest := make([]byte, 32)
	migrationExec(t, db, `INSERT INTO symptom_attachments
		(car_id, symptom_id, media_kind, file_path, content_type, file_digest, duration_sec, size_bytes, created_at)
		VALUES (?, ?, 'audio', 'users/1/cars/1/symptoms/a.webm', 'audio/webm', ?, 1.5, 100, '2026-12-02T10:00:00Z')`,
		car.scope.CarID, legacyID, digest)
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO symptom_attachments
		(car_id, symptom_id, media_kind, file_path, content_type, file_digest, size_bytes, created_at)
		VALUES (?, ?, 'other', 'users/1/cars/1/symptoms/b.webm', 'audio/webm', ?, 100, '2026-12-02T10:00:00Z')`,
		car.scope.CarID, legacyID, digest); err == nil {
		t.Fatal("symptom_attachments accepted unknown media_kind")
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO symptom_attachments
		(car_id, symptom_id, media_kind, file_path, content_type, file_digest, size_bytes, created_at)
		VALUES (?, ?, 'video', 'users/1/cars/1/symptoms/b.avi', 'video/x-msvideo', ?, 100, '2026-12-02T10:00:00Z')`,
		car.scope.CarID, legacyID, digest); err == nil {
		t.Fatal("symptom_attachments accepted unsupported content_type")
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatalf("down after use: %v", err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM symptoms WHERE id = ? AND note = 'Старая запись'", legacyID); count != 1 {
		t.Fatal("down migration lost symptom row")
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT id FROM symptom_attachments LIMIT 1"); err == nil {
		t.Fatal("symptom_attachments survived down migration")
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT ambient_temp_c FROM symptoms LIMIT 1"); err == nil {
		t.Fatal("ambient_temp_c survived down migration")
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.UpTo(ctx, 137); err != nil {
		t.Fatalf("re-up to 137: %v", err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestSymptomContextAndAttachments(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 99201)
	other := migrationCar(t, db, 99202)
	ctx := WithActor(t.Context(), car.scope.UserID)
	temp := -5
	saved, created, err := car.CreateSymptom(ctx, domain.Symptom{
		Date: "2026-12-01", Note: "Стук на холодную", AmbientTempC: &temp,
		DrivingConditions: []domain.DrivingCondition{domain.DrivingColdStart, domain.DrivingIdle},
	}, "")
	if err != nil || !created || saved.AmbientTempC == nil || *saved.AmbientTempC != -5 ||
		len(saved.DrivingConditions) != 2 || saved.DrivingConditions[0] != domain.DrivingColdStart {
		t.Fatalf("created symptom = %+v, err = %v", saved, err)
	}
	km := int64(42000)
	note, date := "Стук справа", "2026-12-02"
	updated, err := car.UpdateSymptom(ctx, saved.ID, SymptomPatch{
		Date: &date, OdometerKm: &km, SetOdometerKm: true, Note: &note,
		DrivingConditions: []domain.DrivingCondition{domain.DrivingHighway}, SetDrivingConditions: true,
	})
	if err != nil || updated.Note != note || updated.AmbientTempC == nil || *updated.AmbientTempC != -5 ||
		len(updated.DrivingConditions) != 1 || updated.DrivingConditions[0] != domain.DrivingHighway {
		t.Fatalf("updated symptom = %+v, err = %v", updated, err)
	}
	cleared, err := car.UpdateSymptom(ctx, saved.ID, SymptomPatch{SetAmbientTempC: true})
	if err != nil || cleared.AmbientTempC != nil || cleared.Note != note || cleared.OdometerKm == nil || *cleared.OdometerKm != km {
		t.Fatalf("cleared symptom = %+v, err = %v", cleared, err)
	}
	attachment := domain.SymptomAttachment{
		SymptomID: saved.ID, MediaKind: "audio", ContentType: "audio/webm",
		FilePath:   fmt.Sprintf("users/%d/cars/%d/symptoms/a.webm", car.scope.UserID, car.scope.CarID),
		FileDigest: make([]byte, 32), DurationSec: new(1.5), SizeBytes: 100,
	}
	createdAttachment, err := car.CreateSymptomAttachment(ctx, attachment)
	if err != nil || createdAttachment.ID == 0 || createdAttachment.CreatedAt == "" {
		t.Fatalf("created attachment = %+v, err = %v", createdAttachment, err)
	}
	items, err := car.SymptomAttachments(ctx, saved.ID)
	if err != nil || len(items) != 1 || items[0].ID != createdAttachment.ID {
		t.Fatalf("attachments = %+v, err = %v", items, err)
	}
	if _, err := other.SymptomAttachments(ctx, saved.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car attachments err = %v", err)
	}
	crossAttachment := attachment
	crossAttachment.SymptomID = saved.ID
	crossAttachment.FilePath = fmt.Sprintf("users/%d/cars/%d/symptoms/a.webm", other.scope.UserID, other.scope.CarID)
	otherCtx := WithActor(t.Context(), other.scope.UserID)
	if _, err := other.CreateSymptomAttachment(otherCtx, crossAttachment); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car attachment create err = %v", err)
	}
	if _, err := car.DeleteSymptomAttachment(ctx, saved.ID+999, createdAttachment.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong symptom delete err = %v", err)
	}
	paths, err := car.DeleteSymptomMedia(ctx, saved.ID)
	if err != nil || len(paths) != 1 || paths[0] != attachment.FilePath {
		t.Fatalf("delete media paths = %v, err = %v", paths, err)
	}
	if _, err := car.Symptom(ctx, saved.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted symptom err = %v", err)
	}
	if items, err := car.SymptomAttachments(ctx, saved.ID); !errors.Is(err, ErrNotFound) || len(items) != 0 {
		t.Fatalf("attachments after symptom delete = %+v, err = %v", items, err)
	}
}
func TestSymptomPatchConcurrentDisjointFields(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 99204)
	ctx := WithActor(t.Context(), car.scope.UserID)
	note := "Обновлённая заметка"
	temp := -17
	for i := 0; i < 10; i++ {
		saved, _, err := car.CreateSymptom(ctx, domain.Symptom{Date: "2026-12-01", Note: fmt.Sprintf("old-%d", i)}, "")
		if err != nil {
			t.Fatal(err)
		}
		start := make(chan struct{})
		errs := make(chan error, 2)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			<-start
			_, err := car.UpdateSymptom(ctx, saved.ID, SymptomPatch{Note: &note})
			errs <- err
		}()
		go func() {
			defer wg.Done()
			<-start
			_, err := car.UpdateSymptom(ctx, saved.ID, SymptomPatch{AmbientTempC: &temp, SetAmbientTempC: true})
			errs <- err
		}()
		close(start)
		wg.Wait()
		close(errs)
		for err := range errs {
			if err != nil {
				t.Fatal(err)
			}
		}
		final, err := car.Symptom(ctx, saved.ID)
		if err != nil || final.Note != note || final.AmbientTempC == nil || *final.AmbientTempC != temp {
			t.Fatalf("lost concurrent patch: %+v, err = %v", final, err)
		}
	}
}

func TestSymptomAttachmentPathsCleanedOnCarDelete(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	user, err := db.EnsureUserWithDefaultCar(t.Context(), 99301, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(t.Context(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	car := db.ForCar(scope)
	ctx := WithActor(t.Context(), user.ID)
	saved, _, err := car.CreateSymptom(ctx, domain.Symptom{Date: "2026-12-01", Note: "Стук"}, "")
	if err != nil {
		t.Fatal(err)
	}
	attPath := fmt.Sprintf("users/%d/cars/%d/symptoms/voice.webm", scope.UserID, scope.CarID)
	if _, err := car.CreateSymptomAttachment(ctx, domain.SymptomAttachment{
		SymptomID: saved.ID, MediaKind: "audio", ContentType: "audio/webm",
		FilePath: attPath, FileDigest: make([]byte, 32), SizeBytes: 100,
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.ArchiveCar(ctx, user.ID, scope.CarID); err != nil {
		t.Fatal(err)
	}
	paths, err := db.DeleteCar(ctx, user.ID, scope.CarID)
	if err != nil || !slices.Contains(paths, attPath) {
		t.Fatalf("car delete paths = %v, err = %v", paths, err)
	}
}
