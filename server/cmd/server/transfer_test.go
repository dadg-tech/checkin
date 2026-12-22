package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/storetest"
	"checkin/server/internal/uploads"

	"filippo.io/age"
)

func TestNewInstanceTransfer(t *testing.T) {
	ctx := t.Context()
	source := t.TempDir()
	registry := accountdeletion.NewRegistry()
	registryPath := filepath.Join(source, accountdeletion.RegistryName)
	if err := registry.Save(registryPath); err != nil {
		t.Fatal(err)
	}
	db := storetest.OpenSQLite(t, filepath.Join(source, "checkin.sqlite"))
	owner, err := db.EnsureUserWithDefaultCar(ctx, 101, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	car, err := db.ActiveCarScope(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.EnsureUserWithDefaultCar(ctx, 102, "Delete after snapshot"); err != nil {
		t.Fatal(err)
	}
	const path = "users/1/cars/1/attachments/receipt.pdf"
	const receipt = "attachment with private purchase details"
	execute := func(query string, args ...any) {
		t.Helper()
		if _, err := db.DB.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	execute("UPDATE cars SET name='Roadster',currency='EUR' WHERE id=?", car.CarID)
	execute(`INSERT INTO expenses (car_id,created_by_user_id,entry_date,category,amount_kopecks,ledger_currency,exchange_json,created_at,updated_at)
 VALUES (?,?,'2026-05-20','parking',125,'EUR','{"currency":"USD","amountMinor":100,"rateMicros":1250000}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, car.CarID, owner.ID)
	execute(`INSERT INTO attachments (car_id,expense_id,file_path,original_name,content_type,size_bytes,created_at,created_by_user_id)
 VALUES (?,1,?,'receipt.pdf','application/pdf',?,CURRENT_TIMESTAMP,?)`, car.CarID, path, len(receipt), owner.ID)
	execute("INSERT INTO sessions VALUES ('do-not-transfer',x'01',9999999999)")
	keySpec := func(value byte) string {
		return "test:" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{value}, 32))
	}
	keys, err := uploads.ParseKeyRing(keySpec(1))
	if err != nil {
		t.Fatal(err)
	}
	files := uploads.WrapEncrypted(uploads.NewLocal(filepath.Join(source, "uploads")), keys)
	if _, err = files.Put(path, bytes.NewBufferString(receipt), 1024); err != nil {
		t.Fatal(err)
	}
	key, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	identity := filepath.Join(t.TempDir(), "test.agekey")
	if err = os.WriteFile(identity, []byte(key.String()+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	env := testEnv{"DATA_DIR": source, "CHECKIN_BACKUP_RECIPIENTS": key.Recipient().String(), "CHECKIN_BACKUP_IDENTITY_FILE": identity}
	archive := filepath.Join(t.TempDir(), "garage.tar.gz.age")
	if err = run(ctx, []string{"backup", archive}, env.get); err != nil {
		t.Fatal(err)
	}
	sealed, err := os.ReadFile(archive)
	if err != nil || bytes.Contains(sealed, []byte(receipt)) {
		t.Fatal("expected sealed archive")
	}
	parent := t.TempDir()
	dest := filepath.Join(parent, "new")
	env["DATA_DIR"] = dest
	transfer := func(extra ...string) error {
		return run(ctx, append(append([]string{"restore", "--new-instance", "--deletion-registry", registryPath}, extra...), archive), env.get)
	}
	reject := func(extra ...string) {
		t.Helper()
		if err := transfer(extra...); err == nil {
			t.Fatal("accepted unsafe transfer")
		}
		if entries, err := os.ReadDir(parent); err != nil || len(entries) != 0 {
			t.Fatalf("failed transfer left data: %v %v", entries, err)
		}
	}
	reject("--force")
	reject("--legacy-plaintext")
	reject() // no upload key
	env["UPLOAD_ENCRYPTION_KEYS"] = keySpec(2)
	reject() // wrong key, same key ID
	env["UPLOAD_ENCRYPTION_KEYS"] = keySpec(1)
	if err = accountdeletion.NewRegistry().Save(registryPath); err != nil {
		t.Fatal(err)
	}
	reject() // unrelated deletion history
	registry.Entries[registry.Digest(102)] = time.Now().UTC().Add(time.Minute)
	if err = registry.Save(registryPath); err != nil {
		t.Fatal(err)
	}
	if err = transfer(); err != nil {
		t.Fatal(err)
	}
	if err = transfer(); err == nil {
		t.Fatal("overwrote restored instance")
	}
	restored := storetest.OpenSQLite(t, filepath.Join(dest, "checkin.sqlite"))
	var count int
	for _, query := range []string{
		"SELECT count(*) FROM sessions", "SELECT count(*) FROM users WHERE telegram_id=102",
		`SELECT 1-count(*) FROM cars c JOIN expenses e ON e.car_id=c.id JOIN attachments a ON e.id=a.expense_id
 WHERE c.currency='EUR' AND c.name='Roadster' AND e.ledger_currency='EUR' AND e.amount_kopecks=125
 AND json_extract(e.exchange_json,'$.currency')='USD' AND a.original_name='receipt.pdf'`,
	} {
		if err := restored.DB.QueryRowContext(ctx, query).Scan(&count); err != nil || count != 0 {
			t.Fatalf("transfer invariant failed: %s (%d, %v)", query, count, err)
		}
	}
	got, err := accountdeletion.Load(filepath.Join(dest, accountdeletion.RegistryName))
	if err != nil || !got.Includes(registry) {
		t.Fatalf("missing current deletion registry: %v", err)
	}
	file, err := uploads.WrapEncrypted(uploads.NewLocal(filepath.Join(dest, "uploads")), keys).Open(path)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(file)
	if err = errors.Join(err, file.Close()); err != nil || string(data) != receipt {
		t.Fatal("lost receipt contents")
	}
}
