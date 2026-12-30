package store_test

import (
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
	var kept int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM expenses WHERE id = ?", sharedExpense).Scan(&kept); err != nil || kept != 1 {
		t.Errorf("shared car lost its expense: %d, %v", kept, err)
	}
	var months int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM bank_months WHERE car_id = ?", own.CarID).Scan(&months); err != nil || months != 0 {
		t.Errorf("deleted car kept %d bank months, %v", months, err)
	}
}
