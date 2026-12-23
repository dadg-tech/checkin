package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"

	"filippo.io/age"
)

func TestReleaseRecovery(t *testing.T) {
	binary := os.Getenv("CHECKIN_BASELINE_BIN")
	if binary == "" {
		t.Skip("set CHECKIN_BASELINE_BIN to a previous release executable")
	}
	ctx := t.Context()
	live := t.TempDir()
	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(t.TempDir(), "identity")
	if err := os.WriteFile(key, []byte(identity.String()+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	baseline := func(args ...string) {
		t.Helper()
		cmd := exec.CommandContext(ctx, binary, args...)
		cmd.Env = []string{"DATA_DIR=" + live, "CHECKIN_BACKUP_RECIPIENTS=" + identity.Recipient().String()}
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("baseline %s: %v: %s", args[0], err, out)
		}
	}
	baseline("migrate")
	baseline("account-deletion", "init")
	const receipt = "%PDF-1.4\nreceipt-data"
	const attachment = "users/1/cars/2/attachments/receipt.pdf"
	file := filepath.Join(live, "uploads", attachment)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(receipt), 0600); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(ctx, filepath.Join(live, "checkin.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	// Seed the released schema directly so changes to current write APIs cannot mask upgrade bugs.
	_, err = db.DB.ExecContext(ctx, `
		INSERT INTO users (id,telegram_id,display_name,created_at,updated_at) VALUES (1,123456789,'Owner',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO cars (id,user_id,name,created_at,updated_at) VALUES (2,1,'Demo',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO expenses (car_id,created_by_user_id,entry_date,category,amount_kopecks,created_at,updated_at)
		VALUES (2,1,'2026-05-20','parking',12345,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO attachments (car_id, expense_id, file_path, original_name, content_type, size_bytes, created_at, created_by_user_id)
		VALUES (2,1,?,'receipt.pdf','application/pdf',?,CURRENT_TIMESTAMP,1);
		INSERT INTO sessions VALUES ('test-session',x'01',9999999999);`, attachment, len(receipt))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(t.TempDir(), "garage.tar.gz.age")
	baseline("backup", archive)

	fresh := storetest.OpenSQLite(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	const versionSQL = "SELECT max(version_id) FROM goose_db_version WHERE is_applied = 1"
	var wantVersion int
	if err := fresh.DB.QueryRowContext(ctx, versionSQL).Scan(&wantVersion); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, dir string
		sessions  int
	}{
		{"upgrade", live, 1}, {"restore", t.TempDir(), 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := testEnv{"DATA_DIR": tc.dir, "CHECKIN_BACKUP_IDENTITY_FILE": key}
			current := func(args ...string) {
				t.Helper()
				if err := run(ctx, args, env.get); err != nil {
					t.Fatalf("%s: %v", args[0], err)
				}
			}
			if tc.name == "restore" {
				current("account-deletion", "init")
				current("restore", "--deletion-registry", filepath.Join(live, accountdeletion.RegistryName), archive)
			}
			current("migrate")
			current("migrate")
			db, err := store.Open(ctx, filepath.Join(tc.dir, "checkin.sqlite"))
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			var path string
			if err := db.DB.QueryRowContext(ctx, "SELECT file_path FROM attachments WHERE expense_id=1 AND car_id=2 AND created_by_user_id=1").Scan(&path); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(filepath.Join(tc.dir, "uploads", path))
			if err != nil || path != attachment || string(data) != receipt {
				t.Fatalf("receipt missing or altered: %v", err)
			}
			var version int
			if err := db.DB.QueryRowContext(ctx, versionSQL).Scan(&version); err != nil {
				t.Fatal(err)
			}
			if version != wantVersion {
				t.Fatalf("schema version %d, fresh database has %d", version, wantVersion)
			}
			var count, sessions, violations int
			var integrity string
			err = db.DB.QueryRowContext(ctx, `
				SELECT count(*), (SELECT count(*) FROM sessions),
				  (SELECT count(*) FROM pragma_foreign_key_check), (SELECT * FROM pragma_integrity_check)
				FROM expenses e JOIN cars c ON c.id=e.car_id JOIN users u ON u.id=c.user_id
				WHERE u.telegram_id=123456789 AND e.created_by_user_id=u.id AND c.name='Demo' AND e.amount_kopecks=12345`).Scan(&count, &sessions, &violations, &integrity)
			if err != nil {
				t.Fatal(err)
			}
			if count != 1 || sessions != tc.sessions || violations != 0 || integrity != "ok" {
				t.Fatalf("matching expenses=%d sessions=%d foreign key violations=%d integrity=%q", count, sessions, violations, integrity)
			}
		})
	}
}
