package store

import (
	"database/sql"
	"errors"
	"testing"
)

func TestWithWriteTx(t *testing.T) {
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 123456789)
	ctx := t.Context()
	carID := car.scope.CarID
	ownerID := car.scope.UserID

	for _, tc := range []struct {
		name     string
		write    string
		callback error
	}{
		{name: "commit", write: "committed"},
		{name: "rollback", write: "rolled back", callback: errors.New("callback failed")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const selectName = "SELECT name FROM cars WHERE id = ?"
			wantName := tc.write
			if tc.callback != nil {
				if err := db.DB.QueryRowContext(ctx, selectName, carID).Scan(&wantName); err != nil {
					t.Fatal(err)
				}
			}
			err := withCarWriteTx(ctx, car.carCore, func(tx *sql.Tx) error {
				if _, err := tx.ExecContext(ctx, "UPDATE cars SET name = ? WHERE id = ?", tc.write, carID); err != nil {
					return err
				}
				return tc.callback
			})
			if err != tc.callback {
				t.Fatalf("withWriteTx returned %v, want %v", err, tc.callback)
			}
			var name string
			if err := db.DB.QueryRowContext(ctx, selectName, carID).Scan(&name); err != nil {
				t.Fatal(err)
			}
			if name != wantName {
				t.Fatalf("car name = %q, want %q", name, wantName)
			}
		})
	}

	assertRejected := func(t *testing.T) {
		t.Helper()
		err := withCarWriteTx(ctx, car.carCore, func(*sql.Tx) error {
			t.Fatal("callback called for an inactive car")
			return nil
		})
		if err != ErrNotFound {
			t.Fatalf("withWriteTx returned %v, want %v", err, ErrNotFound)
		}
	}
	if err := db.ArchiveCar(ctx, ownerID, carID); err != nil {
		t.Fatal(err)
	}
	t.Run("archived", assertRejected)
	if _, err := db.DeleteCar(ctx, ownerID, carID); err != nil {
		t.Fatal(err)
	}
	t.Run("deleted", assertRejected)
}
