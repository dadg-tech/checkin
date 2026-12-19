package storetest

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"checkin/server/internal/store"
)

var (
	templateOnce  sync.Once
	templateBytes []byte
	templateErr   error
)

func migratedTemplate() ([]byte, error) {
	templateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "checkin-store-template-*")
		if err != nil {
			templateErr = err
			return
		}
		defer os.RemoveAll(dir)

		path := filepath.Join(dir, "template.sqlite")
		ctx := context.Background()
		db, err := store.Open(ctx, path)
		if err != nil {
			templateErr = err
			return
		}
		if _, err := db.DB.ExecContext(ctx, "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
			_ = db.DB.Close()
			templateErr = err
			return
		}
		if err := db.Migrate(ctx); err != nil {
			_ = db.DB.Close()
			templateErr = err
			return
		}
		if _, err := db.DB.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;"); err != nil {
			_ = db.DB.Close()
			templateErr = err
			return
		}
		if err := db.DB.Close(); err != nil {
			templateErr = err
			return
		}
		templateBytes, templateErr = os.ReadFile(path)
	})
	return templateBytes, templateErr
}

// Open opens a migrated SQLite store at path using a cached migrated schema snapshot
// when path does not yet exist, avoiding repeated Goose migrations in tests.
func Open(t testing.TB, path string) *store.Store {
	t.Helper()
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		data, err := migratedTemplate()
		if err != nil {
			t.Fatalf("prepare migrated template: %v", err)
		}
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatalf("seed test sqlite: %v", err)
		}
	}
	db, err := store.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = db.DB.Close()
	})
	if _, err := db.DB.ExecContext(t.Context(), "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
		t.Fatal(err)
	}
	return db
}
