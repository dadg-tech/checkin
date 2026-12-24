package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"

	"filippo.io/age"
)

func TestBackupCLIEncryptsAndRemovesCredentials(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	ctx := t.Context()
	source := t.TempDir()
	db := storetest.OpenSQLite(t, filepath.Join(source, "checkin.sqlite"))
	if err := db.OpsRepo.PublishProcessHealth(ctx, "worker", "{}"); err != nil {
		t.Fatal(err)
	}
	user, err := db.EnsureUserWithDefaultCar(ctx, 123456789, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	editor, err := db.EnsureUserWithDefaultCar(ctx, 123456790, "Editor")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, created_at)
		VALUES (?, ?, ?, CURRENT_TIMESTAMP)`, user.ID, scope.CarID, editor.ID); err != nil {
		t.Fatal(err)
	}
	const session = "session-canary-5fa66184"
	const invite = "invite-canary-8d209d81"
	if _, err := db.DB.ExecContext(ctx, "INSERT INTO sessions VALUES (?, ?, 9999999999)", session, []byte(session)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO beta_invites (code, creator_id, request_key, created_at)
		VALUES (?, ?, 'request', '2026-12-12')`, invite, user.ID); err != nil {
		t.Fatal(err)
	}
	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	wrongKey, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(t.TempDir(), "key")
	wrongPath := filepath.Join(t.TempDir(), "wrong-key")
	for path, key := range map[string]*age.HybridIdentity{keyPath: identity, wrongPath: wrongKey} {
		if err := os.WriteFile(path, []byte(key.String()+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	env["DATA_DIR"] = source
	env["CHECKIN_BACKUP_RECIPIENTS"] = identity.Recipient().String()

	output := t.TempDir()
	archivePath := filepath.Join(output, "backup.tar.gz.age")
	if err := run(ctx, []string{"backup", archivePath}, env.get); err == nil ||
		!bytes.Contains([]byte(err.Error()), []byte("current deletion registry")) {
		t.Fatalf("backup without a source registry: %v", err)
	}
	if _, err := os.Stat(archivePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("failed backup published an archive: %v", err)
	}
	if err := run(ctx, []string{"account-deletion", "init"}, env.get); err != nil {
		t.Fatal(err)
	}
	if err := run(ctx, []string{"backup", archivePath}, env.get); err != nil {
		t.Fatal(err)
	}
	sealed, err := os.ReadFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := run(ctx, []string{"backup", archivePath}, env.get); err == nil {
		t.Fatal("backup overwrote an existing archive")
	}
	decrypted, err := age.Decrypt(bytes.NewReader(sealed), identity)
	if err != nil {
		t.Fatal(err)
	}
	zipped, err := gzip.NewReader(decrypted)
	if err != nil {
		t.Fatal(err)
	}
	defer zipped.Close()
	tarReader := tar.NewReader(zipped)
	foundDatabase := false
	for {
		entry, err := tarReader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if entry.Name == "checkin.sqlite" {
			foundDatabase = true
			data, err := io.ReadAll(tarReader)
			if err != nil {
				t.Fatal(err)
			}
			if bytes.Contains(data, []byte(session)) || bytes.Contains(data, []byte(invite)) {
				t.Fatal("archived SQLite bytes contain credentials")
			}
		}
	}
	if !foundDatabase {
		t.Fatal("archive lacks its SQLite database")
	}
	if _, err := db.AuthorizeCar(ctx, editor.ID, scope.CarID, store.PermRead); err != nil {
		t.Fatalf("backup changed live family access: %v", err)
	}
	var liveSession string
	if err := db.DB.QueryRowContext(ctx, "SELECT token FROM sessions").Scan(&liveSession); err != nil || liveSession != session {
		t.Fatalf("backup changed the live session: %v", err)
	}
	if err := db.DB.QueryRowContext(ctx, "SELECT code FROM beta_invites").Scan(&liveSession); err != nil || liveSession != invite {
		t.Fatalf("backup changed the live invitation: %v", err)
	}

	target := filepath.Join(t.TempDir(), "restore")
	env["DATA_DIR"] = target
	registryPath := filepath.Join(source, accountdeletion.RegistryName)
	restore := func(path string) error {
		return run(ctx, []string{"restore", "--deletion-registry", registryPath, path}, env.get)
	}
	env["CHECKIN_BACKUP_IDENTITY_FILE"] = wrongPath
	if err := restore(archivePath); err == nil {
		t.Fatal("wrong identity restored the archive")
	}
	env["CHECKIN_BACKUP_IDENTITY_FILE"] = keyPath
	broken := filepath.Join(output, "changed.tar.gz.age")
	tampered := bytes.Clone(sealed)
	tampered[len(tampered)-1] ^= 1
	for _, data := range [][]byte{tampered, sealed[:len(sealed)-1], append(bytes.Clone(sealed), 0)} {
		if err := os.WriteFile(broken, data, 0600); err != nil {
			t.Fatal(err)
		}
		if err := restore(broken); err == nil {
			t.Fatal("damaged archive was accepted")
		}
		if _, err := os.Stat(filepath.Join(target, "checkin.sqlite")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("failed restore changed the target: %v", err)
		}
	}
	if err := restore(archivePath); err != nil {
		t.Fatal(err)
	}
	restored := storetest.OpenSQLite(t, filepath.Join(target, "checkin.sqlite"))
	var reports int
	if err := restored.DB.QueryRowContext(ctx, "SELECT count(*) FROM process_health").Scan(&reports); err != nil || reports != 0 {
		t.Fatalf("restored process reports = %d, err = %v", reports, err)
	}
	if _, err := restored.AuthorizeCar(ctx, user.ID, scope.CarID, store.PermRead); err != nil {
		t.Fatalf("owner lost access: %v", err)
	}
	if _, err := restored.AuthorizeCar(ctx, editor.ID, scope.CarID, store.PermRead); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("encrypted archive restored editor access: %v", err)
	}
}

func TestBackupCLIRejectsFileAboveRestoreLimit(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	ctx := t.Context()
	source := t.TempDir()
	storetest.OpenSQLite(t, filepath.Join(source, "checkin.sqlite"))
	if err := accountdeletion.NewRegistry().Save(filepath.Join(source, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	uploads := filepath.Join(source, "uploads")
	if err := os.Mkdir(uploads, 0700); err != nil {
		t.Fatal(err)
	}
	oversized, err := os.Create(filepath.Join(uploads, "oversized"))
	if err != nil {
		t.Fatal(err)
	}
	err = errors.Join(oversized.Truncate(128<<20+1), oversized.Close())
	if err != nil {
		t.Fatal(err)
	}
	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	env["DATA_DIR"] = source
	env["CHECKIN_BACKUP_RECIPIENTS"] = identity.Recipient().String()

	archivePath := filepath.Join(t.TempDir(), "oversized.tar.gz.age")
	err = run(ctx, []string{"backup", archivePath}, env.get)
	if err == nil || !bytes.Contains([]byte(err.Error()), []byte("exceeds")) {
		t.Fatalf("backup size error = %v", err)
	}
	if _, err := os.Stat(archivePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("oversized backup was published: %v", err)
	}
}
