package store

import (
	"errors"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestFamilyCarAccessMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 47)
	owner := migrationCar(t, db, 101).scope
	single := migrationCar(t, db, 102).scope
	editor := migrationCar(t, db, 103).scope
	other := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id,name,created_at,updated_at)
		VALUES (?, 'Вторая', '', '') RETURNING id`, owner.UserID)
	archived := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id,name,created_at,updated_at,archived_at)
		VALUES (?, 'Архив', '', '', '2026-01-03') RETURNING id`, owner.UserID)
	migrationExec(t, db, `INSERT INTO garage_members(owner_user_id,member_user_id,created_at,revoked_at)
		VALUES (?1,?2,'2026-01-01',NULL), (?3,?2,'2026-01-01','2026-01-02')`, owner.UserID, editor.UserID, single.UserID)
	migrationExec(t, db, `INSERT INTO garage_member_invites(owner_user_id,code,request_key,created_at,revoked_at)
		VALUES (?1,'ambiguous','key1','',NULL), (?2,'sole','key2','',NULL), (?2,'revoked','key3','','2026-01-03')`,
		owner.UserID, single.UserID)
	if _, err := provider.UpTo(ctx, 48); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM garage_members WHERE revoked_at IS NULL"); count != 0 {
		t.Fatal("old binary could read car grants as garage grants")
	}
	status, err := db.FamilyStatus(ctx, owner.UserID)
	if err != nil || len(status.Members) != 3 || status.Used != 1 || len(status.Invites) != 0 {
		t.Fatalf("migrated family = %+v, %v", status, err)
	}
	for _, id := range []domain.CarID{owner.CarID, other, archived} {
		if active := migrationValue[bool](t, db, `SELECT EXISTS (SELECT 1 FROM car_members
			WHERE owner_user_id = ? AND member_user_id = ? AND car_id = ? AND role = 'editor' AND revoked_at IS NULL)`, owner.UserID, editor.UserID, id); !active {
			t.Fatalf("lost existing access to car %d", id)
		}
	}
	later := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id,name,created_at,updated_at)
		VALUES (?, 'Новая', '', '') RETURNING id`, owner.UserID)
	for _, id := range []domain.CarID{later, single.CarID} {
		if _, err := db.AuthorizeCar(ctx, editor.UserID, id, PermRead); !errors.Is(err, ErrNotFound) {
			t.Fatalf("unexpected access to car %d: %v", id, err)
		}
	}
	for _, code := range []string{"ambiguous", "revoked", "sole"} {
		if _, err := db.AdmitGarageMember(ctx, 103, "", code); !errors.Is(err, ErrInviteInvalid) {
			t.Fatalf("accepted old code %q: %v", code, err)
		}
	}
	if _, err := provider.DownTo(ctx, 47); err == nil || !strings.Contains(err.Error(), "revoke_car_grants_before_downgrade") {
		t.Fatalf("downgrade must not expand family grants: %v", err)
	}
	migrationExec(t, db, "UPDATE car_members SET revoked_at = '2026-03-01'")
	if id := migrationValue[domain.CarID](t, db, "SELECT car_id FROM garage_member_invites WHERE code = 'sole' AND revoked_at IS NULL"); id != single.CarID {
		t.Fatalf("sole legacy invite was assigned to car %d", id)
	}
	if _, err := provider.DownTo(ctx, 47); err == nil || !strings.Contains(err.Error(), "revoke_car_grants_before_downgrade") {
		t.Fatalf("downgrade must also reject active single-car invites: %v", err)
	}
	migrationExec(t, db, "UPDATE garage_member_invites SET revoked_at = '2026-03-01' WHERE code = 'sole'")
	if _, err := provider.DownTo(ctx, 47); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.UpTo(ctx, 48); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM car_members WHERE revoked_at IS NULL"); count != 0 {
		t.Fatalf("re-upgrade restored %d revoked grants", count)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM garage_member_invites WHERE revoked_at IS NULL"); count != 0 {
		t.Fatalf("re-upgrade restored %d retired invites", count)
	}

	t.Run("authorize_after_link_digest_upgrade", func(t *testing.T) {
		accessDB, accessProvider := migrationDB(t, 47)
		accessOwner := migrationCar(t, accessDB, 201).scope
		accessSingle := migrationCar(t, accessDB, 202).scope
		accessEditor := migrationCar(t, accessDB, 203).scope
		accessOther := migrationValue[domain.CarID](t, accessDB, `INSERT INTO cars (user_id,name,created_at,updated_at)
			VALUES (?, 'Вторая', '', '') RETURNING id`, accessOwner.UserID)
		accessArchived := migrationValue[domain.CarID](t, accessDB, `INSERT INTO cars (user_id,name,created_at,updated_at,archived_at)
			VALUES (?, 'Архив', '', '', '2026-01-03') RETURNING id`, accessOwner.UserID)
		migrationExec(t, accessDB, `INSERT INTO garage_members(owner_user_id,member_user_id,created_at,revoked_at)
			VALUES (?1,?2,'2026-01-01',NULL), (?3,?2,'2026-01-01','2026-01-02')`, accessOwner.UserID, accessEditor.UserID, accessSingle.UserID)
		if _, err := accessProvider.UpTo(ctx, 71); err != nil {
			t.Fatal(err)
		}
		for _, id := range []domain.CarID{accessOwner.CarID, accessOther, accessArchived} {
			if _, err := accessDB.AuthorizeCar(ctx, accessEditor.UserID, id, PermRead); err != nil {
				t.Fatalf("lost existing access to car %d after link-digest upgrade: %v", id, err)
			}
		}
		accessLater := migrationValue[domain.CarID](t, accessDB, `INSERT INTO cars (user_id,name,created_at,updated_at)
			VALUES (?, 'Новая', '', '') RETURNING id`, accessOwner.UserID)
		for _, id := range []domain.CarID{accessLater, accessSingle.CarID} {
			if _, err := accessDB.AuthorizeCar(ctx, accessEditor.UserID, id, PermRead); !errors.Is(err, ErrNotFound) {
				t.Fatalf("unexpected access to car %d after link-digest upgrade: %v", id, err)
			}
		}
	})
}
