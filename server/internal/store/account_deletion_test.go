package store_test

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestAccountDeletionRemovesAuthoredRecords(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 4242, "Удаляемый")
	if err != nil {
		t.Fatal(err)
	}
	friend, err := db.EnsureUserWithDefaultCar(ctx, 4343, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	own, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	shared, err := db.ActiveCarScope(ctx, friend.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO car_members(owner_user_id, car_id, member_user_id, role, created_at)
		VALUES (?, ?, ?, 'editor', ?)`, friend.ID, shared.CarID, user.ID, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	shared, err = db.AuthorizeCar(ctx, user.ID, shared.CarID, store.PermRead)
	if err != nil {
		t.Fatal(err)
	}

	const day = "2026-12-01"
	author := store.WithActor(ctx, user.ID)
	var sharedExpense int64
	for _, scope := range []domain.CarScope{own, shared} {
		car := db.ForCar(scope)
		expense, _, err := car.CreateExpenseWithTemplate(author, domain.Expense{
			Category: domain.Fuel, Amount: 100000, Date: day, OdometerKm: new(int64(50000)), Source: domain.Manual,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		sharedExpense = expense.ID
		if _, err := car.CreateMaintenance(author, domain.MaintenanceItem{
			Kind: domain.MaintenanceService, Title: "Масло", DueDate: new(day), IntervalMonths: new(int64(12)),
		}, day); err != nil {
			t.Fatal(err)
		}
		if _, _, err := car.CreateServiceLog(author, domain.CreateServiceLogInput{
			Kind: "repair", Title: "Ремонт", WorkInput: domain.WorkInput{DoneDate: day, Amount: new(domain.Kopecks(5000))},
		}, "account-deletion"); err != nil {
			t.Fatal(err)
		}
		if _, err := car.CreateIssue(author, domain.CarIssue{Title: "Стук", Severity: domain.SeverityLow, ReportedDate: day}); err != nil {
			t.Fatal(err)
		}
	}

	reading, _, err := db.ForCar(shared).CreateReading(author, 60000, day)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ForCar(shared).MCPUpdateOdometerReading(author, reading.ID,
		store.ReadingChanges{OdometerKm: new(int64(60100))}, "account-deletion-audit", day); err != nil {
		t.Fatal(err)
	}
	log, _, err := db.ForCar(shared).CreateServiceLog(author, domain.CreateServiceLogInput{
		Kind: "repair", Title: "Удалённая работа", WorkInput: domain.WorkInput{DoneDate: day, OdometerKm: new(int64(50500))},
	}, "deleted-work")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ForCar(shared).MCPDeleteServiceLog(author, log.Log.ID, "delete-work"); err != nil {
		t.Fatal(err)
	}
	const authorName = "SELECT COUNT(*) FROM record_audit WHERE actor_display_name = 'Удаляемый'"
	var named int
	if err := db.DB.QueryRowContext(ctx, authorName).Scan(&named); err != nil || named != 2 {
		t.Fatalf("change log before deletion has %d names, %v", named, err)
	}

	registry := accountdeletion.NewRegistry()
	registry.Entries[registry.Digest(4242)] = time.Now().Add(time.Second)
	report, err := db.ApplyAccountDeletions(ctx, registry, t.TempDir())
	if err != nil || report.AccountsRemoved != 1 {
		t.Fatalf("deletion = %+v, %v", report, err)
	}
	for table, query := range map[string]string{
		"users":       "SELECT COUNT(*) FROM users WHERE id = ?",
		"cars":        "SELECT COUNT(*) FROM cars WHERE user_id = ?",
		"expenses":    "SELECT COUNT(*) FROM expenses WHERE created_by_user_id = ?",
		"car_members": "SELECT COUNT(*) FROM car_members WHERE member_user_id = ?",
	} {
		var count int
		if err := db.DB.QueryRowContext(ctx, query, user.ID).Scan(&count); err != nil || count != 0 {
			t.Errorf("%s still has %d rows, %v", table, count, err)
		}
	}
	if err := db.DB.QueryRowContext(ctx, authorName).Scan(&named); err != nil || named != 0 {
		t.Errorf("change log kept the deleted name %d times, %v", named, err)
	}
	var kept int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM expenses WHERE id = ?", sharedExpense).Scan(&kept); err != nil || kept != 1 {
		t.Errorf("shared car lost its expense: %d, %v", kept, err)
	}
	owned, err := db.ActiveCarScope(ctx, friend.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ForCar(owned).MCPRestoreRecord(store.WithActor(ctx, friend.ID), store.RecordTypeServiceLog, log.Log.ID, "restore-work"); err != nil {
		t.Errorf("owner cannot restore a record of a deleted author: %v", err)
	}
	var restored int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM odometer_readings
		WHERE service_log_id = ? AND odometer_km = 50500 AND created_by_user_id IS NULL`, log.Log.ID).Scan(&restored); err != nil || restored != 1 {
		t.Errorf("restored work has %d readings, %v", restored, err)
	}
	var months int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM bank_months WHERE car_id = ?", own.CarID).Scan(&months); err != nil || months != 0 {
		t.Errorf("deleted car kept %d bank months, %v", months, err)
	}
}

func TestAccountDeletionByDADGID(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	const issuer, subject = "https://id.example", "subject-1"
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	account, err := db.EnsureDADGUserWithDefaultCar(ctx, issuer, subject, "Удаляемый")
	if err != nil {
		t.Fatal(err)
	}
	bystander, err := db.EnsureDADGUserWithDefaultCar(ctx, issuer, "subject-2", "Сосед")
	if err != nil {
		t.Fatal(err)
	}
	older, err := db.EnsureUserWithDefaultCar(ctx, 4343, "Telegram")
	if err != nil {
		t.Fatal(err)
	}
	registry := accountdeletion.NewRegistry()
	digest, err := db.DADGDeletionDigest(ctx, registry, subject)
	if err != nil || digest != registry.DigestDADG(issuer, subject) {
		t.Fatalf("digest = %q, %v", digest, err)
	}
	if _, err := db.DADGDeletionDigest(ctx, registry, "missing"); err == nil {
		t.Fatal("unknown DADG ID was accepted")
	}
	registry.Entries[digest] = time.Now().Add(time.Second)
	apply := func(want int) {
		t.Helper()
		report, err := db.ApplyAccountDeletions(ctx, registry, t.TempDir())
		if err != nil || report.AccountsRemoved != want {
			t.Fatalf("deletion = %+v, %v, want %d accounts", report, err, want)
		}
	}
	apply(1)
	if _, err := db.FindDADGUser(ctx, issuer, subject); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted account %d still signs in: %v", account.ID, err)
	}
	if user, err := db.FindDADGUser(ctx, issuer, "subject-2"); err != nil || user.ID != bystander.ID {
		t.Fatalf("other account = %+v, %v", user, err)
	}

	// The freed DADG ID now belongs to an account that existed before the deletion.
	if err := db.LinkDADGIdentity(ctx, older.ID, issuer, subject); err != nil {
		t.Fatal(err)
	}
	apply(0)
	if digest, err := db.DADGDeletionDigest(ctx, registry, subject); err != nil || digest != registry.Digest(4343) {
		t.Fatalf("linked Telegram account digest = %q, %v", digest, err)
	}
}

func TestAccountDeletionKeepsRecreatedDADGAccount(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	const issuer, subject = "https://id.example", "returning"
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	registry := accountdeletion.NewRegistry()
	registry.Entries[registry.DigestDADG(issuer, subject)] = time.Now().Add(-time.Minute)
	if _, err := db.EnsureDADGUserWithDefaultCar(ctx, issuer, subject, "Вернулся"); err != nil {
		t.Fatal(err)
	}
	report, err := db.ApplyAccountDeletions(ctx, registry, t.TempDir())
	if err != nil || report.AccountsRemoved != 0 {
		t.Fatalf("deletion = %+v, %v", report, err)
	}
}
