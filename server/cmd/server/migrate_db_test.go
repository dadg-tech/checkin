package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	"checkin/server/internal/uploads"

	"filippo.io/age"
)

func TestMigrateDBAndPostgresBackupRestoreRoundTrip(t *testing.T) {
	pgURL := os.Getenv("CHECKIN_TEST_POSTGRES_URL")
	if pgURL == "" {
		t.Skip("set CHECKIN_TEST_POSTGRES_URL to run SQLite <-> PostgreSQL migration and backup round-trip tests")
	}
	ctx := t.Context()

	// 1. Seed a rich SQLite database with users, cars, expenses, refunds,
	//    service logs, circular car_issues.resolved_log_id, and an attachment.
	srcDir := t.TempDir()
	srcDBPath := filepath.Join(srcDir, "checkin.sqlite")
	srcDB := storetest.OpenSQLite(t, srcDBPath)
	user, err := srcDB.EnsureUserWithDefaultCar(ctx, 777001, "Postgres Migrator")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := srcDB.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	car := srcDB.ForCar(scope)
	actCtx := store.WithActor(ctx, user.ID)
	exp1, _, err := car.CreateExpenseWithTemplate(actCtx, domain.Expense{
		Date:     "2026-04-10",
		Category: domain.Fuel,
		Amount:   domain.Kopecks(450000),
		Comment:  "Лукойл 95",
	}, "exp-fuel-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	logRes, _, err := car.CreateServiceLog(actCtx, domain.CreateServiceLogInput{
		Kind:  domain.LogRepair,
		Title: "Замена свечей",
		WorkInput: domain.WorkInput{
			DoneDate: "2026-04-12",
			Amount:   new(domain.Kopecks(890000)),
		},
	}, "log-repair-1")
	if err != nil {
		t.Fatal(err)
	}
	// Create a resolved car_issue pointing to service_log (circular FK).
	if _, err := srcDB.DB.ExecContext(ctx, `
		INSERT INTO car_issues (car_id, title, description, severity, status, reported_date, resolved_at, resolved_log_id, created_at, updated_at, created_by_user_id)
		VALUES (?, 'Пропуски зажигания', '', 'high', 'resolved', '2026-04-11', '2026-04-12T10:00:00Z', ?, '2026-04-11T10:00:00Z', '2026-04-12T10:00:00Z', ?)`,
		scope.CarID, logRes.Log.ID, user.ID); err != nil {
		t.Fatal(err)
	}
	// Seed an ai_call_metrics row with a pending confirmation referencing cars.id
	// to confirm topological FK order on both SQLite->PG and PG->SQLite transfer.
	if _, err := srcDB.DB.ExecContext(ctx, `
		INSERT INTO ai_call_metrics (created_at, feature, model, status, confirmed, confirmation_user_id, confirmation_car_id)
		VALUES ('2026-04-12T10:00:00Z', 'estimate_parse', 'test-model', 'ok', 0, ?, ?)`,
		user.ID, scope.CarID); err != nil {
		t.Fatal(err)
	}
	// Add a session and active invite to confirm Postgres backup strips them.
	if _, err := srcDB.DB.ExecContext(ctx, `INSERT INTO sessions VALUES ('canary-sess', ?, 9999999999)`, []byte("canary-sess")); err != nil {
		t.Fatal(err)
	}
	// Save an upload file and attachment record.
	attRel := "users/1/cars/1/attachments/att-01HZZZZZZZZZZZZZZZZZZZZZZZ.pdf"
	attDisk := filepath.Join(srcDir, "uploads", filepath.FromSlash(attRel))
	if err := os.MkdirAll(filepath.Dir(attDisk), 0700); err != nil {
		t.Fatal(err)
	}
	const attPayload = "%PDF-1.4\npostgres-backup-test"
	if err := os.WriteFile(attDisk, []byte(attPayload), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := srcDB.DB.ExecContext(ctx, `
		INSERT INTO attachments (car_id, expense_id, file_path, original_name, content_type, size_bytes, created_at, created_by_user_id)
		VALUES (?, ?, ?, 'receipt.pdf', 'application/pdf', ?, '2026-04-10T10:00:00Z', ?)`,
		scope.CarID, exp1.ID, attRel, len(attPayload), user.ID); err != nil {
		t.Fatal(err)
	}
	uploadStore := uploads.NewLocal(filepath.Join(srcDir, "uploads"))
	namespace := fmt.Sprintf("users/%d/cars/%d/", user.ID, scope.CarID)
	coverPath, symptomPath := namespace+"car-cover-test", namespace+"symptoms/test.jpg"
	const coverBytes, symptomBytes = 120, 240
	for path, size := range map[string]int64{coverPath: coverBytes, symptomPath: symptomBytes} {
		if _, err := uploadStore.Put(path, bytes.NewReader(make([]byte, size)), size); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := car.ReplacePhoto(actCtx, &coverPath, new("image/jpeg"), coverBytes); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateSymptomWithReceipt(actCtx, domain.Symptom{
		Date: "2026-04-12", Note: "Check vibration", FilePath: symptomPath,
		ContentType: "image/jpeg", FileDigest: make([]byte, 32),
	}, "symptom", [32]byte{}, symptomBytes); err != nil {
		t.Fatal(err)
	}
	assertMediaUsage := func(db *store.Store) {
		t.Helper()
		usage, err := db.ForCar(scope).CarMediaUsage(ctx)
		if err != nil || usage.Bytes != int64(len(attPayload))+coverBytes+symptomBytes || usage.Files != 3 {
			t.Fatalf("media usage = %+v, err = %v", usage, err)
		}
	}
	if err := accountdeletion.NewRegistry().Save(filepath.Join(srcDir, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	if err := srcDB.Close(); err != nil {
		t.Fatal(err)
	}

	// 2. Provision an empty isolated PostgreSQL schema and run `migrate-db`.
	pgTarget := storetest.OpenPostgres(t, pgURL)
	pgDSN := pgTarget.Target()
	if err := pgTarget.Close(); err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer
	if err := runMigrateDB(ctx, []string{"--from", srcDBPath, "--to", pgDSN, "--force"}, &out); err != nil {
		t.Fatalf("migrate-db sqlite->postgres failed: %v", err)
	}
	var summary struct {
		SourceDialect       string `json:"sourceDialect"`
		DestinationDialect  string `json:"destinationDialect"`
		TablesCopied        int    `json:"tablesCopied"`
		RowsCopied          int64  `json:"rowsCopied"`
		ExpensesTotalKopeck int64  `json:"expensesTotalKopecks"`
	}
	if err := json.Unmarshal(out.Bytes(), &summary); err != nil {
		t.Fatalf("decode migrate-db summary: %v (%s)", err, out.String())
	}
	if summary.SourceDialect != "sqlite" || summary.DestinationDialect != "postgres" || summary.ExpensesTotalKopeck != 1340000 {
		t.Fatalf("unexpected migrate-db summary: %+v", summary)
	}

	// 3. Verify --verify-only passes and identity sequences advance past migrated IDs.
	out.Reset()
	if err := runMigrateDB(ctx, []string{"--from", srcDBPath, "--to", pgDSN, "--verify-only"}, &out); err != nil {
		t.Fatalf("migrate-db --verify-only failed: %v", err)
	}
	pgDB, err := store.Open(ctx, pgDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer pgDB.Close()
	assertMediaUsage(pgDB)
	pgCar := pgDB.ForCar(scope)
	exp2, created, err := pgCar.CreateExpenseWithTemplate(store.WithActor(ctx, user.ID), domain.Expense{
		Date:     "2026-04-15",
		Category: domain.Parking,
		Amount:   domain.Kopecks(12000),
		Comment:  "После миграции",
	}, "exp-after-pg-1", nil)
	if err != nil || !created || exp2.ID <= exp1.ID {
		t.Fatalf("insert after migration failed (sequence check): exp=%+v created=%v err=%v", exp2, created, err)
	}

	// 4. Take an encrypted backup directly from PostgreSQL and restore into BOTH
	//    a fresh SQLite DATA_DIR and a fresh PostgreSQL schema.
	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(t.TempDir(), "backup.key")
	if err := os.WriteFile(keyPath, []byte(identity.String()+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(t.TempDir(), "pg-backup.tar.gz.age")
	pgEnv := testEnv{
		"DATA_DIR":                  srcDir,
		"DATABASE_URL":              pgDSN,
		"CHECKIN_BACKUP_RECIPIENTS": identity.Recipient().String(),
	}
	if err := run(ctx, []string{"backup", archivePath}, pgEnv.get); err != nil {
		t.Fatalf("backup from postgres failed: %v", err)
	}

	// 4a. Restore Postgres backup into fresh SQLite DATA_DIR.
	sqliteRestoreDir := t.TempDir()
	sqliteEnv := testEnv{
		"DATA_DIR":                     sqliteRestoreDir,
		"CHECKIN_BACKUP_IDENTITY_FILE": keyPath,
	}
	if err := run(ctx, []string{"restore", "--deletion-registry", filepath.Join(srcDir, accountdeletion.RegistryName), archivePath}, sqliteEnv.get); err != nil {
		t.Fatalf("restore postgres backup to sqlite failed: %v", err)
	}
	restoredSQLite, err := store.Open(ctx, filepath.Join(sqliteRestoreDir, "checkin.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer restoredSQLite.Close()
	assertExpenseSum(t, ctx, restoredSQLite, 1352000)
	assertMediaUsage(restoredSQLite)

	// 4b. Restore Postgres backup into a populated PostgreSQL schema with --force
	//     and verify stale login sessions are cleared and uploads/registry stay intact.
	pgRestoreStore := storetest.OpenPostgres(t, pgURL)
	pgRestoreDSN := pgRestoreStore.Target()
	if _, err := pgRestoreStore.DB.ExecContext(ctx, `
		INSERT INTO sessions (token, data, expiry) VALUES ('stale-pg-session', ?, NOW() + INTERVAL '1 hour')`,
		[]byte("stale-session-data")); err != nil {
		t.Fatal(err)
	}
	if err := pgRestoreStore.Close(); err != nil {
		t.Fatal(err)
	}
	pgRestoreDir := t.TempDir()
	pgRestoreEnv := testEnv{
		"DATA_DIR":                     pgRestoreDir,
		"DATABASE_URL":                 pgRestoreDSN,
		"CHECKIN_BACKUP_IDENTITY_FILE": keyPath,
	}
	if err := run(ctx, []string{"restore", "--force", "--deletion-registry", filepath.Join(srcDir, accountdeletion.RegistryName), archivePath}, pgRestoreEnv.get); err != nil {
		t.Fatalf("restore postgres backup to postgres failed: %v", err)
	}
	restoredPG, err := store.Open(ctx, pgRestoreDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer restoredPG.Close()
	assertExpenseSum(t, ctx, restoredPG, 1352000)
	assertMediaUsage(restoredPG)
	var remainingSessions int
	if err := restoredPG.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM sessions").Scan(&remainingSessions); err != nil || remainingSessions != 0 {
		t.Fatalf("forced postgres restore left stale sessions: count=%d err=%v", remainingSessions, err)
	}
	var aiConfirmations int
	if err := restoredPG.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM ai_call_metrics WHERE confirmation_car_id = ?", scope.CarID).Scan(&aiConfirmations); err != nil || aiConfirmations != 1 {
		t.Fatalf("pending AI confirmation lost in postgres restore: count=%d err=%v", aiConfirmations, err)
	}
	if _, err := os.Stat(filepath.Join(pgRestoreDir, "checkin.sqlite")); !os.IsNotExist(err) {
		t.Fatalf("postgres restore unexpectedly left checkin.sqlite in DATA_DIR")
	}
}

func assertExpenseSum(t *testing.T, ctx context.Context, db *store.Store, want int64) {
	t.Helper()
	var sum int64
	if err := db.DB.QueryRowContext(ctx, "SELECT COALESCE(SUM(amount_kopecks), 0) FROM expenses").Scan(&sum); err != nil {
		t.Fatal(err)
	}
	if sum != want {
		t.Fatalf("expense sum = %d, want %d", sum, want)
	}
}
