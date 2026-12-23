package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestExpenseBatchOdometer(t *testing.T) {
	t.Parallel()
	for _, channel := range []string{"csv", "mcp", "receipt"} {
		t.Run(channel, func(t *testing.T) {
			t.Parallel()
			db, car, ctx := setupIntakeTest(t)
			ctx = WithActor(ctx, car.scope.UserID)
			other := secondIntakeCar(t, db, car)
			migrationExec(t, db, "CREATE TABLE updates(car_id BIGINT)")
			if db.IsPostgres() {
				migrationExec(t, db, `CREATE FUNCTION count_updates() RETURNS trigger LANGUAGE plpgsql AS $$
					BEGIN INSERT INTO updates VALUES (NEW.id); RETURN NEW; END; $$`)
				migrationExec(t, db, `CREATE TRIGGER count_updates AFTER UPDATE OF odometer_km ON cars
					FOR EACH ROW EXECUTE FUNCTION count_updates()`)
			} else {
				migrationExec(t, db, `CREATE TRIGGER count_updates AFTER UPDATE OF odometer_km ON cars
					BEGIN INSERT INTO updates VALUES (NEW.id); END`)
			}
			items := []domain.Expense{
				importExpense("2025-01-03", "wash", 1000, "latest"),
				importExpense("2025-01-03", "parking", 2000, "earlier"),
				importExpense("2025-01-01", "wash", 3000, "old"),
				importExpense("2025-01-04", "wash", 4000, "no km"),
			}
			items[0].OdometerKm = new(int64(94000))
			items[1].OdometerKm = new(int64(93000))
			items[2].OdometerKm = new(int64(97000))
			switch channel {
			case "csv":
				for range 2 {
					if _, err := car.ImportExpenses(ctx, items, true); err != nil {
						t.Fatal(err)
					}
				}
			case "mcp":
				preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(items...))
				if err != nil || preview.Ready != len(items) {
					t.Fatalf("preview=%+v err=%v", preview, err)
				}
				for range 2 {
					if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "batch"); err != nil {
						t.Fatal(err)
					}
				}
			case "receipt":
				for range 2 {
					if _, _, err := car.CreateReceiptExpenses(ctx, "batch", [32]byte{1}, items); err != nil {
						t.Fatal(err)
					}
				}
			}
			if n := migrationValue[int](t, db, "SELECT count(*) FROM updates"); n != 1 {
				t.Errorf("odometer updates including replay = %d, want 1", n)
			}
			if n := migrationValue[int](t, db, `SELECT count(*) FROM odometer_readings r JOIN expenses e ON e.id=r.expense_id AND e.car_id=r.car_id
				WHERE e.car_id=? AND r.source='expense' AND r.recorded_date=e.entry_date AND r.odometer_km=e.odometer_km
				AND r.created_by_user_id=e.created_by_user_id AND e.created_by_user_id=?`, car.scope.CarID, car.scope.UserID); n != 3 {
				t.Errorf("matched readings = %d", n)
			}
			if got, err := car.Car(ctx); err != nil || got.OdometerKm != 94000 {
				t.Fatalf("car=%+v err=%v", got, err)
			}
			if got, err := other.Car(ctx); err != nil || got.OdometerKm != 0 {
				t.Fatalf("other car=%+v err=%v", got, err)
			}
		})
	}
}

func TestExpenseReadingAuthorAndRollback(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 778).scope.UserID
	editor := grantTestEditor(t, db, scope)
	actor := WithActor(ctx, scope.ActorID)
	e := importExpense("2025-02-01", "wash", 1000, "")
	e.OdometerKm = new(int64(12000))
	removeFault := installFaultTrigger(t, db, "fail_summary", "cars", "UPDATE OF odometer_km", "")
	if _, _, err := editor.CreateExpenseWithTemplate(actor, e, "retry", nil); err == nil {
		t.Fatal("expected reconciliation failure")
	}
	if n := migrationValue[int](t, db, "SELECT (SELECT count(*) FROM expenses)+(SELECT count(*) FROM odometer_readings)"); n != 0 {
		t.Fatalf("partial write: %d rows", n)
	}
	removeFault()
	saved, created, err := editor.CreateExpenseWithTemplate(actor, e, "retry", nil)
	if err != nil || !created {
		t.Fatalf("retry: %v, %v", created, err)
	}
	_, err = owner.UpdateExpense(WithActor(ctx, scope.UserID), saved.ID, func(e *domain.Expense) error {
		e.OdometerKm = new(int64(12100))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if author := migrationValue[domain.UserID](t, db, "SELECT created_by_user_id FROM odometer_readings WHERE car_id=? AND expense_id=? AND odometer_km=12100", scope.CarID, saved.ID); author != scope.ActorID {
		t.Fatal("owner edit changed the reading author")
	}
	migrationExec(t, db, "UPDATE car_members SET revoked_at=? WHERE car_id=?", domain.Timestamp(), scope.CarID)
	if _, _, err := editor.CreateExpenseWithTemplate(actor, e, "retry", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked replay: %v", err)
	}
}

func TestReceiptRequiresActiveEditorOnWriteAndReplay(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 778).scope.UserID
	editor := grantTestEditor(t, db, scope)
	actor := WithActor(ctx, scope.ActorID)
	items := []domain.Expense{importExpense("2025-02-01", "wash", 1000, "")}
	if _, _, err := editor.CreateReceiptExpenses(WithActor(ctx, scope.UserID), "receipt", [32]byte{}, items); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("mismatched actor: %v", err)
	}
	if _, created, err := editor.CreateReceiptExpenses(actor, "receipt", [32]byte{}, items); err != nil || !created {
		t.Fatalf("save: %v, %v", created, err)
	}
	migrationExec(t, db, "UPDATE car_members SET revoked_at=? WHERE car_id=?", domain.Timestamp(), scope.CarID)
	for _, key := range []string{"receipt", "new"} {
		if _, _, err := editor.CreateReceiptExpenses(actor, key, [32]byte{}, items); !errors.Is(err, ErrNotFound) {
			t.Fatalf("revoked editor %s: %v", key, err)
		}
	}
}
