package store

import (
	"encoding/json"
	"testing"
)

func TestTripSplitMigration(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 53)
	car := migrationCar(t, db, 101)
	ctx := t.Context()
	trip := Trip{
		ID: migrationValue[int64](t, db, `INSERT INTO trips
			(car_id, name, started_at, start_odometer_km, start_expense_seq, created_by_user_id, request_key)
			VALUES (?, 'Озеро', '2026-03-01T10:00:00Z', 100,
				(SELECT COALESCE(MAX(seq), 0) FROM sqlite_sequence WHERE name = 'expenses'), ?, 'trip')
			RETURNING id`, car.scope.CarID, car.scope.UserID),
		Name: "Озеро",
	}
	if _, err := provider.UpTo(ctx, 54); err != nil {
		t.Fatal(err)
	}
	var split TripSplit
	raw := migrationValue[string](t, db, "SELECT split_json FROM trips WHERE car_id = ? AND id = ?", car.scope.CarID, trip.ID)
	if err := json.Unmarshal([]byte(raw), &split); err != nil || split.Participants == nil || split.Payments == nil ||
		len(split.Participants) != 0 || len(split.Payments) != 0 {
		t.Fatalf("default split after migration: %s, %v", raw, err)
	}
	migrationExec(t, db, `UPDATE trips SET split_json = '{"participants":["Олег","Таня"],"payments":[]}'
		WHERE car_id = ? AND id = ?`, car.scope.CarID, trip.ID)
	if _, err := provider.DownTo(ctx, 53); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, `SELECT count(*) FROM pragma_table_info('trips') WHERE name = 'split_json'`); count != 0 {
		t.Fatal("split column survived rollback")
	}
	if count := migrationValue[int](t, db, "SELECT count(*) FROM trips WHERE car_id = ? AND finished_at IS NULL", car.scope.CarID); count != 1 {
		t.Fatalf("after rollback: %d active trips", count)
	}
	if name := migrationValue[string](t, db, "SELECT name FROM trips WHERE car_id = ? AND finished_at IS NULL", car.scope.CarID); name != trip.Name {
		t.Fatalf("after rollback: trip %q", name)
	}
}
