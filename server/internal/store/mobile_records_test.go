package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestMobileRecordsMigrationPreservesExistingCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 114)
	if _, err := provider.DownTo(ctx, 114); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 101)
	migrationExec(t, db, `INSERT INTO mcp_action_receipts (car_id, request_key, request_digest, result_id)
		VALUES (?, 'http:other:key', ?, 1)`, car.scope.CarID, []byte{1})
	if _, err := provider.UpTo(ctx, 115); err != nil {
		t.Fatal(err)
	}
	input := CarNoteInput{Kind: "note", Text: "Persisted note"}
	if _, _, err := car.CreateCarNote(ctx, input, "same-key", nil); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveDocumentExpiry(ctx, "license", new("2036-02-29")); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveDocumentExpiry(ctx, "osago", new("2028-04-07")); err != nil {
		t.Fatal(err)
	}
	if err := car.MarkCarEventsRead(ctx, []string{"expense:11"}); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 114); err != nil {
		t.Fatal(err)
	}
	if keys := migrationValue[string](t, db, "SELECT request_key FROM mcp_action_receipts"); keys != "http:other:key" {
		t.Fatalf("remaining receipt = %q", keys)
	}
	if _, err := provider.UpTo(ctx, 115); err != nil {
		t.Fatal(err)
	}
	records, err := car.MobileRecords(ctx)
	if err != nil || len(records.Notes) != 0 || len(records.ReadEvents) != 0 || records.LicenseExpiry != nil || records.OSAGOExpiry != nil {
		t.Fatalf("records after re-upgrade: %+v, %v", records, err)
	}
	if _, created, err := car.CreateCarNote(ctx, input, "same-key", nil); !created || err != nil {
		t.Fatalf("stale receipt after re-upgrade: %t, %v", created, err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestMobileRecordsCarAndActorDeletion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner, member := provisionTestCar(t, db, 101), provisionTestCar(t, db, 102)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), member.scope.UserID
	editor := grantTestEditor(t, db, scope)
	if err := editor.SaveDocumentExpiry(ctx, "license", new("2036-02-29")); err != nil {
		t.Fatal(err)
	}
	if err := editor.MarkCarEventsRead(ctx, []string{"expense:1"}); err != nil {
		t.Fatal(err)
	}
	if err := owner.SaveDocumentExpiry(ctx, "osago", new("2028-04-07")); err != nil {
		t.Fatal(err)
	}
	note, _, err := editor.CreateCarNote(ctx, CarNoteInput{Kind: "issue", Text: "Rattle"}, "rattle", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := owner.CarNoteFile(ctx, note.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("file read on a text-only note: %v", err)
	}
	migrationExec(t, db, "DELETE FROM users WHERE id = ?", member.scope.UserID)
	if n := migrationValue[int](t, db, "SELECT count(*) FROM driver_license_expiries WHERE user_id = ?", member.scope.UserID); n != 0 {
		t.Fatalf("deleted actor's license date remains")
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM car_event_reads WHERE user_id = ?", member.scope.UserID); n != 0 {
		t.Fatalf("deleted actor's read marker remains")
	}
	records, err := owner.MobileRecords(ctx)
	if err != nil || len(records.Notes) != 1 || records.Notes[0] != note || records.OSAGOExpiry == nil || *records.OSAGOExpiry != "2028-04-07" {
		t.Fatalf("car records after deleting editor: %+v, %v", records, err)
	}
	if err := owner.SaveDocumentExpiry(ctx, "license", new("2031-01-01")); err != nil {
		t.Fatal(err)
	}
	if err := db.ArchiveCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DeleteCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM car_notes WHERE car_id = ?", owner.scope.CarID); n != 0 {
		t.Fatalf("permanently deleted car's note remains")
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM car_osago_expiries WHERE car_id = ?", owner.scope.CarID); n != 0 {
		t.Fatalf("permanently deleted car's OSAGO date remains")
	}
	if date := migrationValue[string](t, db, "SELECT expiry FROM driver_license_expiries WHERE user_id = ?", owner.scope.UserID); date != "2031-01-01" {
		t.Fatalf("license expiry after car deletion = %s", date)
	}
	assertMigrationForeignKeys(t, db)
}
