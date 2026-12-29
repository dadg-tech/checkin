package store

import (
	"testing"

	"checkin/server/internal/domain"
)

func TestViewerAssignmentMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 143)
	if _, err := provider.DownTo(ctx, 143); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 99144)
	member := func(chatID int64, role string) domain.UserID {
		t.Helper()
		id := migrationValue[domain.UserID](t, db, `INSERT INTO users (telegram_id, created_at, updated_at)
			VALUES (?, '2026-01-01', '2026-01-01') RETURNING id`, chatID)
		migrationExec(t, db, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
			VALUES (?, ?, ?, ?, '2026-01-01')`, car.scope.UserID, car.scope.CarID, id, role)
		return id
	}
	invite := func(code, role string) int64 {
		t.Helper()
		return migrationValue[int64](t, db, `INSERT INTO garage_member_invites (owner_user_id, car_id, code, request_key, role, created_at)
			VALUES (?, ?, ?, ?, ?, '2026-01-01') RETURNING id`, car.scope.UserID, car.scope.CarID, code, code, role)
	}
	member(99145, "editor")
	member(99146, "fuel_only")
	invite("existing-editor", "editor")
	deleted := invite("deleted-before-up", "fuel_only")
	migrationExec(t, db, "DELETE FROM garage_member_invites WHERE id = ?", deleted)

	if _, err := provider.UpTo(ctx, 144); err != nil {
		t.Fatal(err)
	}
	viewer := member(99147, "viewer")
	pending := invite("pending-viewer", "viewer")
	if pending <= deleted {
		t.Fatalf("invite sequence rewound to %d from %d", pending, deleted)
	}
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Task", DueDate: new("2026-01-10"), AssignedUserID: &viewer,
	}, "2026-01-01")
	if err != nil {
		t.Fatal(err)
	}
	deleted = invite("deleted-before-down", "viewer")
	migrationExec(t, db, "DELETE FROM garage_member_invites WHERE id = ?", deleted)
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 143); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM car_members WHERE revoked_at IS NULL AND car_id = ?", car.scope.CarID); n != 2 {
		t.Fatalf("active members after rollback = %d, want two original grants", n)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM car_members WHERE member_user_id = ? AND revoked_at IS NULL", viewer); n != 0 {
		t.Fatal("viewer retained access after rollback")
	}
	if at := migrationValue[*string](t, db, "SELECT revoked_at FROM garage_member_invites WHERE id = ?", pending); at == nil {
		t.Fatal("viewer invite stayed active after rollback")
	}
	if n := invite("after-rollback", "fuel_only"); n <= deleted {
		t.Fatalf("invite sequence rewound to %d from %d", n, deleted)
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE car_members SET role = 'viewer'"); err == nil {
		t.Fatal("viewer still passes car_members constraint after rollback")
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE garage_member_invites SET role = 'viewer'"); err == nil {
		t.Fatal("viewer still passes invites constraint after rollback")
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT assigned_user_id FROM maintenance_items"); err == nil {
		t.Fatal("assignment column survived rollback")
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.UpTo(ctx, 144); err != nil {
		t.Fatal(err)
	}
	if id := migrationValue[*int64](t, db, "SELECT assigned_user_id FROM maintenance_items WHERE id = ?", item.ID); id != nil {
		t.Fatalf("assignment restored after rollback: %v", *id)
	}
	assertMigrationForeignKeys(t, db)
}
