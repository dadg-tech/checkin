package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestFuelOnlyTelegramIntake(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	scope := provisionTestCar(t, db, 101).scope
	scope.Role, scope.ActorID = string(domain.RoleFuelOnly), provisionTestCar(t, db, 102).scope.UserID
	migrationExec(t, db, `INSERT INTO car_members(owner_user_id, car_id, member_user_id, role, created_at) VALUES (?, ?, ?, ?, ?)`,
		scope.UserID, scope.CarID, scope.ActorID, scope.Role, domain.Timestamp())
	member := db.ForCar(scope)
	ctx := WithActor(t.Context(), scope.ActorID)
	const day = "2026-12-01"

	fuel := domain.IntakeData{Date: day, Category: domain.Fuel, Amount: 150000, OdometerKm: new(int64(50000))}
	mixed := fuel
	mixed.Works = []domain.IntakeWorkItem{{Title: "Замена масла"}}
	for name, data := range map[string]domain.IntakeData{
		"other category": {Date: day, Category: domain.Wash, Amount: 50000},
		"work with fuel": mixed,
		"mileage only":   {Date: day, OdometerKm: new(int64(50000))},
	} {
		if _, err := member.SaveTelegramIntake(ctx, 102, 0, data, nil); !errors.Is(err, ErrCarForbidden) {
			t.Errorf("%s error = %v, want ErrCarForbidden", name, err)
		}
	}
	saved, err := member.SaveTelegramIntake(ctx, 102, 0, fuel, nil)
	if err != nil || saved.Expense == nil || saved.Reading == nil {
		t.Fatalf("fuel intake = %+v, %v", saved, err)
	}
	if _, err := member.UndoTelegramIntake(ctx, 102, saved.BatchID); err != nil {
		t.Fatalf("undo own fuel: %v", err)
	}
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := member.requireActiveCarTx(ctx, tx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("default car write error = %v, want ErrCarForbidden", err)
	}
}
