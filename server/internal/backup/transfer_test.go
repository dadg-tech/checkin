package backup

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	"github.com/pressly/goose/v3"
)

func TestManifestRequiresExactInventoryAndDeletionHistory(t *testing.T) {
	dir := t.TempDir()
	registry := accountdeletion.NewRegistry()
	digest := registry.Digest(12345)
	cutoff := time.Now().UTC()
	registry.Entries[digest] = cutoff
	hashes := map[string]string{dbFileName: "original", "uploads/receipt.pdf": "receipt"}
	manifest := Manifest{Version: 2, DBFile: dbFileName, CreatedAt: cutoff.Format(time.RFC3339Nano), Files: []string{"uploads/receipt.pdf"}, FileCount: 1, SHA256: hashes, RegistryID: registryID(registry), DeletionCutoffs: registry.Entries}
	save := func() {
		data, err := json.Marshal(manifest)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, manifestFileName), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	save()
	opts := RestoreOptions{Registry: registry, NewInstance: true}
	if err := verifyManifest(dir, hashes, opts); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []map[string]string{
		{dbFileName: "changed", "uploads/receipt.pdf": "receipt"},
		{dbFileName: "original", "uploads/receipt.pdf": "changed"},
		{dbFileName: "original"},
		{dbFileName: "original", "uploads/receipt.pdf": "receipt", "uploads/extra.pdf": "extra"},
	} {
		if err := verifyManifest(dir, bad, opts); err == nil {
			t.Fatal("accepted altered inventory")
		}
	}
	for _, newInstance := range []bool{false, true} {
		for _, tc := range []struct {
			name     string
			registry *accountdeletion.Registry
		}{
			{"unrelated registry", accountdeletion.NewRegistry()},
			{"missing deletion entry", &accountdeletion.Registry{Key: registry.Key}},
			{"older deletion cutoff", &accountdeletion.Registry{Key: registry.Key, Entries: map[string]time.Time{digest: cutoff.Add(-time.Hour)}}},
		} {
			if err := verifyManifest(dir, hashes, RestoreOptions{Registry: tc.registry, NewInstance: newInstance}); err == nil {
				t.Errorf("accepted %s with NewInstance=%t", tc.name, newInstance)
			}
		}
	}
	manifest.RegistryID = ""
	save()
	if err := verifyManifest(dir, hashes, RestoreOptions{Registry: registry}); err == nil {
		t.Fatal("accepted ordinary v2 restore without a manifest registry identity")
	}
	manifest.Version = 1
	manifest.SHA256 = nil
	save()
	if err := verifyManifest(dir, hashes, opts); err == nil {
		t.Fatal("accepted legacy manifest for a new instance")
	}
	opts.NewInstance = false
	if err := verifyManifest(dir, hashes, opts); err != nil {
		t.Fatalf("normal legacy restore no longer supported: %v", err)
	}
}

func TestNoReplaceEvenWhenDestinationAppearsDuringRestore(t *testing.T) {
	parent := t.TempDir()
	from, to := filepath.Join(parent, "staged"), filepath.Join(parent, "existing")
	for _, dir := range []string{from, to} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	existing, err := os.Stat(to)
	if err != nil {
		t.Fatal(err)
	}
	if err = publishNewDirectory(from, to); err == nil {
		t.Fatal("replaced empty directory")
	}
	after, err := os.Stat(to)
	if err != nil || !os.SameFile(existing, after) {
		t.Fatal("destination changed")
	}
}

func TestTransferUpgradeAndNewerSchemaRejection(t *testing.T) {
	ctx := t.Context()
	src := t.TempDir()
	db := storetest.Open(t, filepath.Join(src, dbFileName))
	registry := accountdeletion.NewRegistry()
	if err := registry.Save(filepath.Join(src, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	const versionSQL = "SELECT max(version_id) FROM goose_db_version WHERE is_applied"
	var version int
	if err := db.DB.QueryRowContext(ctx, versionSQL).Scan(&version); err != nil {
		t.Fatal(err)
	}
	// Use the historical schema, then prove the transfer itself migrated it.
	provider, err := goose.NewProvider(goose.DialectSQLite3, db.DB, os.DirFS("../store/migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = provider.DownTo(ctx, 109); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO users (id,telegram_id,created_at,updated_at) VALUES (101,101,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
 INSERT INTO cars (id,user_id,name,created_at,updated_at) VALUES (201,101,'Preserved',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
 INSERT INTO expenses (car_id,entry_date,category,amount_kopecks,created_at,updated_at) VALUES (201,'2025-02-01','parking',199,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	archive := func() *bytes.Buffer {
		snapshot := filepath.Join(t.TempDir(), dbFileName)
		if err := db.Backup(ctx, snapshot); err != nil {
			t.Fatal(err)
		}
		var buf bytes.Buffer
		if err := writeArchive(ctx, db, snapshot, src, &buf); err != nil {
			t.Fatal(err)
		}
		return &buf
	}
	opts := RestoreOptions{Registry: registry, NewInstance: true}
	target := filepath.Join(t.TempDir(), "fresh")
	if _, err := RestoreArchive(ctx, archive(), target, opts); err != nil {
		t.Fatal(err)
	}
	restored, err := store.Open(ctx, filepath.Join(target, dbFileName))
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	var actual int
	if err := restored.DB.QueryRowContext(ctx, versionSQL).Scan(&actual); err != nil || actual != version {
		t.Fatalf("restored schema %d, expected %d: %v", actual, version, err)
	}
	var amount int
	if err := restored.DB.QueryRowContext(ctx, "SELECT amount_kopecks FROM expenses WHERE ledger_currency='RUB' AND car_id=201").Scan(&amount); err != nil || amount != 199 {
		t.Fatalf("upgrade changed ledger: %v, %d", err, amount)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO goose_db_version(version_id,is_applied) VALUES (?,1)`, version+1); err != nil {
		t.Fatal(err)
	}
	target = filepath.Join(t.TempDir(), "unknown")
	if _, err := RestoreArchive(ctx, archive(), target, opts); err == nil {
		t.Fatal("accepted future schema")
	}
	if _, err := os.Stat(target); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("published unsupported schema")
	}
}
