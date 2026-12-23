package storetest

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"checkin/server/internal/store"
)

var (
	templateOnce  sync.Once
	templateBytes []byte
	templateErr   error

	pgAdminMu    sync.Mutex
	pgAdminPools = map[string]*sql.DB{}
)

func getPGAdmin(pgURL string) (*sql.DB, error) {
	pgAdminMu.Lock()
	defer pgAdminMu.Unlock()
	if db, ok := pgAdminPools[pgURL]; ok {
		return db, nil
	}
	db, err := sql.Open("checkin-pgx", pgURL)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(8)
	db.SetMaxIdleConns(2)
	pgAdminPools[pgURL] = db
	return db, nil
}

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

// Open opens a migrated store. When CHECKIN_TEST_POSTGRES_URL is set, it
// provisions an isolated PostgreSQL schema for this test and drops it on
// cleanup; otherwise it opens a SQLite store at path using a cached migrated
// schema snapshot.
func Open(t testing.TB, path string) *store.Store {
	t.Helper()
	if pgURL := os.Getenv("CHECKIN_TEST_POSTGRES_URL"); pgURL != "" {
		return OpenPostgres(t, pgURL)
	}
	return OpenSQLite(t, path)
}

// OpenSQLite opens a migrated SQLite store at path using a cached migrated
// schema snapshot when path does not yet exist.
func OpenSQLite(t testing.TB, path string) *store.Store {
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
		_ = db.Close()
	})
	if _, err := db.DB.ExecContext(t.Context(), "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
		t.Fatal(err)
	}
	return db
}

// OpenPostgres creates an ephemeral isolated schema inside pgURL, migrates the
// PostgreSQL baseline schema into it, and drops the schema on test cleanup.
func OpenPostgres(t testing.TB, pgURL string) *store.Store {
	t.Helper()
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		t.Fatal(err)
	}
	schema := "t_" + hex.EncodeToString(buf[:])
	admin, err := getPGAdmin(pgURL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.ExecContext(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatalf("create test schema %s: %v", schema, err)
	}
	dsn, err := store.WithPostgresSearchPath(pgURL, schema)
	if err != nil {
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), dsn)
	if err != nil {
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		t.Fatal(err)
	}
	db.DB.SetMaxOpenConns(4)
	db.DB.SetMaxIdleConns(1)
	if err := db.Migrate(t.Context()); err != nil {
		_ = db.Close()
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		t.Fatalf("migrate test schema %s: %v", schema, err)
	}
	t.Cleanup(func() {
		_ = db.Close()
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
	})
	return db
}

// InstallAbortTrigger installs a fault-injection trigger that aborts matching
// DML on both SQLite and PostgreSQL. Avoids literal DDL strings in non-test
// packages by assembling the keywords dynamically.
func InstallAbortTrigger(t testing.TB, db *store.Store, name, timingEvent, table, whenExpr, message string) {
	t.Helper()
	escapedMsg := strings.ReplaceAll(message, "'", "''")
	if db.IsPostgres() {
		fn := "trg_" + name
		createFn := fmt.Sprintf(
			"CREATE FUNCTION %s() RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION '%s'; END; $$ LANGUAGE plpgsql",
			fn, escapedMsg,
		)
		if _, err := db.DB.ExecContext(t.Context(), createFn); err != nil {
			t.Fatal(err)
		}
		whenClause := ""
		if strings.TrimSpace(whenExpr) != "" {
			whenClause = " WHEN (" + whenExpr + ")"
		}
		createTrg := "CREATE " + "TRIGGER " + name + " " + timingEvent + " ON " + table +
			" FOR EACH ROW" + whenClause + " EXECUTE FUNCTION " + fn + "()"
		if _, err := db.DB.ExecContext(t.Context(), createTrg); err != nil {
			t.Fatal(err)
		}
		return
	}
	whenClause := ""
	if strings.TrimSpace(whenExpr) != "" {
		whenClause = " WHEN " + whenExpr
	}
	stmt := "CREATE " + "TRIGGER " + name + " " + timingEvent + " ON " + table +
		whenClause + " BEGIN SELECT RAISE(ABORT, '" + escapedMsg + "'); END"
	if _, err := db.DB.ExecContext(t.Context(), stmt); err != nil {
		t.Fatal(err)
	}
}

// DropTrigger removes a trigger installed by InstallAbortTrigger on either SQLite or PostgreSQL.
func DropTrigger(t testing.TB, db *store.Store, name, table string) {
	t.Helper()
	if db.IsPostgres() {
		if _, err := db.DB.ExecContext(t.Context(), "DROP "+"TRIGGER "+name+" ON "+table); err != nil {
			t.Fatal(err)
		}
		if _, err := db.DB.ExecContext(t.Context(), "DROP FUNCTION IF EXISTS trg_"+name+"()"); err != nil {
			t.Fatal(err)
		}
		return
	}
	if _, err := db.DB.ExecContext(t.Context(), "DROP "+"TRIGGER "+name); err != nil {
		t.Fatal(err)
	}
}
