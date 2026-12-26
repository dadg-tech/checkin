package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestTripExpenseMembershipMigration(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 116)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 114); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 767)
	legacyID := migrationValue[int64](t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2020-01-01', 'wash', 1000, '', '') RETURNING id`, car.scope.CarID)
	if _, err := provider.UpTo(ctx, 116); err != nil {
		t.Fatal(err)
	}
	legacy, err := car.ExpenseByID(ctx, legacyID)
	if err != nil || legacy.TripID != nil || legacy.Amount != 1000 {
		t.Fatalf("legacy expense after migration = %+v, %v", legacy, err)
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE expenses SET trip_id = -1 WHERE id = ?", legacyID); err == nil {
		t.Fatal("schema accepted a negative trip assignment")
	}
	migrationExec(t, db, "UPDATE expenses SET trip_id = 0 WHERE id = ?", legacyID)
	if _, err := provider.DownTo(ctx, 114); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if amount := migrationValue[domain.Kopecks](t, db, "SELECT amount_kopecks FROM expenses WHERE id = ?", legacyID); amount != 1000 {
		t.Fatalf("expense amount after rollback = %d", amount)
	}
}

func TestTripExpenseWindow(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	other := secondIntakeCar(t, db, car)
	ctx = WithActor(ctx, car.scope.UserID)
	today := domain.Today()
	add := func(target *CarStore, date string, amount domain.Kopecks) int64 {
		t.Helper()
		e, _, err := target.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: date, Category: domain.Parking, Amount: amount, Source: domain.Manual,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		return e.ID
	}

	add(car, today, 100)
	first, _, err := car.StartTrip(ctx, StartTripInput{Name: "Туда", OdometerKm: 100}, "out")
	if err != nil {
		t.Fatal(err)
	}
	add(other, today, 200)
	add(car, "2000-01-01", 300)
	add(car, "9999-12-31", 400)
	parking := add(car, today, 500)
	ml := int64(12345)
	fuel, err := car.SaveTelegramIntake(ctx, 777, 51, domain.IntakeData{
		Source: domain.Voice, Date: today, Category: domain.Fuel, Amount: 10000, LitersML: &ml,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	done, err := car.FinishTrip(ctx, first.ID, 200, nil)
	if err != nil || done.EntryCount != 2 || done.TotalKopecks.Int64() != 10500 ||
		done.FuelCount != 1 || done.TotalLiters != 12.345 || len(done.ByCategory) != 2 ||
		done.ByCategory[0].Category != domain.Fuel || done.ByCategory[1].TotalKopecks.Int64() != 500 {
		t.Fatalf("trip at finish = %+v, %v", done, err)
	}

	add(car, today, 600)
	if _, _, err := car.StartTrip(ctx, StartTripInput{Name: "Обратно", OdometerKm: 205}, "back"); err != nil {
		t.Fatal(err)
	}
	add(car, today, 700)
	entries, err := car.TripExpenses(ctx, first.ID)
	if err != nil || len(entries) != 2 || entries[0].ID != fuel.Expense.ID || entries[1].ID != parking {
		t.Fatalf("trip journal = %+v, %v", entries, err)
	}
	if _, err := car.UpdateExpense(ctx, parking, func(e *domain.Expense) error {
		e.Amount = 955
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, fuel.BatchID); err != nil {
		t.Fatal(err)
	}
	items, err := car.Trips(ctx, false)
	if err != nil || len(items) != 2 || items[0].TotalKopecks.Int64() != 700 ||
		items[1].TotalKopecks.Int64() != 955 || items[1].EntryCount != 1 || items[1].FuelCount != 0 ||
		items[1].DistanceKm != 100 || items[1].CostPerKmKopecks.Int64() != 10 {
		t.Fatalf("history after correction = %+v, %v", items, err)
	}
	entries, err = car.TripExpenses(ctx, first.ID)
	if err != nil || len(entries) != 1 || entries[0].Amount != 955 {
		t.Fatalf("trip journal after correction = %+v, %v", entries, err)
	}
}

func TestTripDateLine(t *testing.T) {
	t.Parallel()
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	east, west := 840, -720
	start, _, err := car.StartTrip(ctx, StartTripInput{Name: "Острова", OdometerKm: 100, UTCOffsetMinutes: &east}, "east")
	if err != nil {
		t.Fatal(err)
	}
	for _, day := range []string{domain.Today(), start.StartDate} {
		_, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Date: day, Amount: 100, Category: domain.Wash, Source: domain.Manual}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
	}
	if items, err := car.Trips(ctx, true); err != nil || len(items) != 1 || items[0].EntryCount != 2 {
		t.Fatalf("server and departure dates = %+v, %v", items, err)
	}
	done, err := car.FinishTrip(ctx, start.ID, 110, &west)
	if err != nil || done.EndDate == nil || *done.EndDate != start.StartDate || done.EntryCount != 2 {
		t.Fatalf("finish across date line = %+v, %v", done, err)
	}
	if c, err := car.Car(ctx); err != nil || c.OdometerKm != 110 {
		t.Fatalf("odometer after date line = %+v, %v", c, err)
	}

	// At the destination it is still the previous day, while the
	// departure timezone has already advanced to the following day.
	finishedAt := "2026-03-01T23:30:00-12:00"
	var trip Trip
	dates, err := trip.expenseDates("2026-03-02T18:00:00+14:00", &finishedAt, time.Time{})
	if err != nil || dates.first != "2026-03-01" || dates.last != "2026-03-03" {
		t.Fatalf("date range = %+v, %v", dates, err)
	}
}

func TestTripMigrationAndDeletionAtBoundary(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 51)
	car := migrationCar(t, db, 101)
	ctx := WithActor(t.Context(), car.scope.UserID)
	migrationExec(t, db, `
		INSERT INTO expenses (id, car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (11, ?, ?, 'wash', 1000, '', '')`, car.scope.CarID, domain.Today())
	if _, err := provider.UpTo(ctx, 52); err != nil {
		t.Fatal(err)
	}
	trip := Trip{
		ID: migrationValue[int64](t, db, `INSERT INTO trips
			(car_id, name, started_at, start_odometer_km, start_expense_seq, created_by_user_id, request_key)
			VALUES (?, 'За город', ?, 100,
				`+expenseSequence(car.isPG())+`, ?, 'start')
			RETURNING id`, car.scope.CarID, domain.Timestamp(), car.scope.UserID),
		Name: "За город",
	}
	migrationExec(t, db, `INSERT INTO odometer_readings
		(car_id, odometer_km, recorded_date, source, created_by_user_id, created_at)
		VALUES (?, 100, ?, 'manual', ?, ?)`, car.scope.CarID, domain.Today(), car.scope.UserID, domain.Timestamp())
	migrationExec(t, db, `UPDATE cars SET odometer_km = 100, odometer_updated_at = ?, updated_at = ? WHERE id = ?`,
		domain.Today(), domain.Timestamp(), car.scope.CarID)
	if entries := migrationValue[int](t, db, `SELECT count(*) FROM expenses
		WHERE car_id = ? AND entry_date BETWEEN ? AND ?
		AND id > (SELECT start_expense_seq FROM trips WHERE car_id = ? AND id = ?)
		AND id <= `+expenseSequence(car.isPG())+``,
		car.scope.CarID, domain.Today(), domain.Today(), car.scope.CarID, trip.ID); entries != 0 {
		t.Fatalf("trip after upgrade = %+v, entries = %d", trip, entries)
	}
	if deleted := migrationValue[int64](t, db, "DELETE FROM expenses WHERE car_id = ? AND id = 11 RETURNING id", car.scope.CarID); deleted != 11 {
		t.Fatalf("deleted expense = %d", deleted)
	}
	migrationExec(t, db, `UPDATE trips SET finished_at = ?, end_odometer_km = 120,
		end_expense_seq = `+expenseSequence(car.isPG())+`
		WHERE car_id = ? AND id = ?`, domain.Timestamp(), car.scope.CarID, trip.ID)
	migrationExec(t, db, `INSERT INTO odometer_readings
		(car_id, odometer_km, recorded_date, source, created_by_user_id, created_at)
		VALUES (?, 120, ?, 'manual', ?, ?)`, car.scope.CarID, domain.Today(), car.scope.UserID, domain.Timestamp())
	migrationExec(t, db, `UPDATE cars SET odometer_km = 120, odometer_updated_at = ?, updated_at = ? WHERE id = ?`,
		domain.Today(), domain.Timestamp(), car.scope.CarID)
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 51); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if readings, err := car.Readings(ctx); err != nil || len(readings) != 2 {
		t.Fatalf("readings after rollback = %+v, %v", readings, err)
	}
}
