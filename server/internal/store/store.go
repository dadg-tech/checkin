package store

import (
	"checkin/server/internal/bmwcover"
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

//go:embed migrations/sqlite/*.sql migrations/postgres/*.sql
var migrations embed.FS

// SquashedBaselineVersion is the Goose version ID of the squashed baseline
// migration. Existing v0.6.0 SQLite databases already have version 110 applied.
const SquashedBaselineVersion int64 = 110

type Dialect string

const (
	DialectSQLite   Dialect = "sqlite"
	DialectPostgres Dialect = "postgres"
)

var ErrNotFound = errors.New("record not found")

// IsPostgresDSN reports whether target is a PostgreSQL connection URL.
func IsPostgresDSN(target string) bool {
	trimmed := strings.TrimSpace(target)
	return strings.HasPrefix(trimmed, "postgres://") || strings.HasPrefix(trimmed, "postgresql://")
}

// ResolveTarget chooses the database target from DATABASE_URL (if non-empty)
// or falls back to the local SQLite database inside dataDir.
func ResolveTarget(dataDir, databaseURL string) string {
	trimmed := strings.TrimSpace(databaseURL)
	if trimmed != "" {
		return trimmed
	}
	return filepath.Join(dataDir, "checkin.sqlite")
}

func (s *storeCore) Dialect() Dialect {
	if s == nil || s.dialect == "" {
		return DialectSQLite
	}
	return s.dialect
}

func (s *storeCore) IsPostgres() bool {
	return s.Dialect() == DialectPostgres
}

// Target returns the original path or PostgreSQL DSN used to open this store.
func (s *storeCore) Target() string {
	if s == nil {
		return ""
	}
	return s.target
}

// Database exposes the underlying handle to metrics adapters.
func (s *storeCore) Database() *sql.DB {
	if s == nil {
		return nil
	}
	return s.DB
}

// Ready checks that the garage schema can be queried without exposing data.
func (s *storeCore) Ready(ctx context.Context) error {
	var exists bool
	return s.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM cars LIMIT 1)").Scan(&exists)
}

func (s *storeCore) SetOwnerTelegramID(id int64) {
	if s != nil {
		s.ownerTelegramID = id
	}
}

// SetWhitelistTelegramIDs sets process-only grants before serving any requests.
// The database flag belongs to manual grants and survives configuration changes.
func (s *storeCore) SetWhitelistTelegramIDs(ids []int64) {
	s.envWhitelist = make(map[int64]bool, len(ids))
	for _, id := range ids {
		if id > 0 {
			s.envWhitelist[id] = true
		}
	}
}

func (s *storeCore) IsWhitelistLocked(telegramID int64) bool {
	return telegramID > 0 && (telegramID == s.ownerTelegramID || s.envWhitelist[telegramID])
}

// Open opens either a local SQLite database file (expecting the parent
// directory to exist) or a PostgreSQL database when target is a postgres:// URL.
func Open(ctx context.Context, target string) (*Store, error) {
	return open(ctx, target, false)
}

// OpenBackupSource opens a read-only handle to a SQLite file or PostgreSQL URL.
func OpenBackupSource(ctx context.Context, target string) (*Store, error) {
	return open(ctx, target, true)
}

func open(ctx context.Context, target string, readOnly bool) (*Store, error) {
	if IsPostgresDSN(target) {
		return openPostgres(ctx, strings.TrimSpace(target), readOnly)
	}
	return openSQLite(ctx, target, readOnly)
}

func openSQLite(ctx context.Context, path string, readOnly bool) (*Store, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	dsn := url.URL{
		Scheme:   "file",
		Path:     filepath.ToSlash(absolute),
		RawQuery: "_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_txlock=immediate",
	}
	if readOnly {
		dsn.RawQuery += "&mode=ro"
	}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	// Serialize short repository transactions and session writes inside this process.
	db.SetMaxOpenConns(1)
	if readOnly {
		return newStoreFromCore(&storeCore{dialect: DialectSQLite, target: absolute, DB: db}), nil
	}
	var mode string
	if err = db.QueryRowContext(ctx, "PRAGMA journal_mode = WAL").Scan(&mode); err != nil {
		db.Close()
		return nil, err
	}
	if mode != "wal" {
		db.Close()
		return nil, fmt.Errorf("SQLite journal mode is %q, expected wal", mode)
	}
	dsn.RawQuery = "mode=ro&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)"
	return newStoreFromCore(&storeCore{
		dialect:   DialectSQLite,
		target:    absolute,
		DB:        db,
		readDSN:   dsn.String(),
		inviteKey: rand.Text(),
		covers:    bmwcover.Pilot(),
	}), nil
}

func openPostgres(ctx context.Context, dsn string, readOnly bool) (*Store, error) {
	openDSN := dsn
	var err error
	if readOnly {
		openDSN, err = WithPostgresReadOnly(dsn)
		if err != nil {
			return nil, err
		}
	}
	db, err := sql.Open(postgresDriverName, openDSN)
	if err != nil {
		return nil, err
	}
	if readOnly {
		db.SetMaxOpenConns(4)
		db.SetMaxIdleConns(2)
	} else {
		db.SetMaxOpenConns(25)
		db.SetMaxIdleConns(5)
		db.SetConnMaxLifetime(30 * time.Minute)
		db.SetConnMaxIdleTime(5 * time.Minute)
	}
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	if readOnly {
		return newStoreFromCore(&storeCore{dialect: DialectPostgres, target: dsn, DB: db}), nil
	}
	readDSN, err := WithPostgresReadOnly(dsn)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return newStoreFromCore(&storeCore{
		dialect:   DialectPostgres,
		target:    dsn,
		DB:        db,
		readDSN:   readDSN,
		inviteKey: rand.Text(),
		covers:    bmwcover.Pilot(),
	}), nil
}

// WithPostgresReadOnly returns a PostgreSQL DSN configured with
// default_transaction_read_only=on.
func WithPostgresReadOnly(dsn string) (string, error) {
	return withPostgresParameter(dsn, "default_transaction_read_only", "on")
}

// WithPostgresSearchPath returns a PostgreSQL DSN whose connections default to
// the given schema search_path.
func WithPostgresSearchPath(dsn, schema string) (string, error) {
	return withPostgresParameter(dsn, "search_path", schema)
}

func withPostgresParameter(dsn, key, value string) (string, error) {
	u, err := url.Parse(dsn)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set(key, value)
	u.RawQuery = strings.ReplaceAll(q.Encode(), "+", "%20")
	return u.String(), nil
}

// EnableSummaryReaders is called once after migration, before serving requests.
// Keep CLI operations and backups on their original connection.
func (s *storeCore) EnableSummaryReaders(ctx context.Context) error {
	return s.enableReaders(ctx, &s.summaryReaders, 2)
}

// EnableAnalyticsReader gives cross-account reports one dedicated read-only pool.
// Concurrent reports wait for it under their request context without occupying
// the writer or either of the interactive summary connections.
func (s *storeCore) EnableAnalyticsReader(ctx context.Context) error {
	return s.enableReaders(ctx, &s.analyticsReader, 1)
}

func (s *storeCore) enableReaders(ctx context.Context, pool **sql.DB, limit int) error {
	if *pool != nil {
		return nil
	}
	if s.readDSN == "" {
		return errors.New("missing reader DSN")
	}
	driverName := "sqlite"
	if s.IsPostgres() {
		driverName = postgresDriverName
	}
	readers, err := sql.Open(driverName, s.readDSN)
	if err != nil {
		return err
	}
	if s.IsPostgres() {
		var ro string
		if err := readers.QueryRowContext(ctx, "SHOW default_transaction_read_only").Scan(&ro); err != nil || strings.ToLower(strings.TrimSpace(ro)) != "on" {
			_ = readers.Close()
			if err != nil {
				return fmt.Errorf("verify read-only postgres pool: %w", err)
			}
			return fmt.Errorf("postgres reader pool is not read-only (default_transaction_read_only=%q)", ro)
		}
	}
	readers.SetMaxOpenConns(limit)
	if err = readers.PingContext(ctx); err != nil {
		readers.Close()
		return err
	}
	*pool = readers
	return nil
}

func (s *storeCore) Close() error {
	var err error
	if s.summaryReaders != nil {
		err = s.summaryReaders.Close()
	}
	if s.analyticsReader != nil {
		err = errors.Join(err, s.analyticsReader.Close())
	}
	return errors.Join(err, s.DB.Close())
}

func (s *storeCore) migrationFSAndDialect() (fs.FS, goose.Dialect, error) {
	if s.IsPostgres() {
		files, err := fs.Sub(migrations, "migrations/postgres")
		return files, goose.DialectPostgres, err
	}
	files, err := fs.Sub(migrations, "migrations/sqlite")
	return files, goose.DialectSQLite3, err
}

func (s *storeCore) Migrate(ctx context.Context) error {
	if !s.IsPostgres() {
		if err := s.checkLegacySQLiteBaseline(ctx); err != nil {
			return err
		}
	}
	files, dialect, err := s.migrationFSAndDialect()
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(dialect, s.DB, files)
	if err != nil {
		return err
	}
	_, err = provider.Up(ctx)
	return err
}

func (s *storeCore) checkLegacySQLiteBaseline(ctx context.Context) error {
	exists, err := s.TableExists(ctx, "goose_db_version")
	if err != nil || !exists {
		return err
	}
	var maxVersion sql.NullInt64
	if err := s.DB.QueryRowContext(ctx, "SELECT MAX(version_id) FROM goose_db_version WHERE is_applied = 1").Scan(&maxVersion); err != nil {
		return err
	}
	if maxVersion.Valid && maxVersion.Int64 > 0 && maxVersion.Int64 < SquashedBaselineVersion {
		return fmt.Errorf("database schema version %d is older than Check-in v0.6.0 (%d); upgrade to v0.6.0 first before upgrading to this release", maxVersion.Int64, SquashedBaselineVersion)
	}
	return nil
}

// TableExists reports whether table name exists in the active schema.
func (s *storeCore) TableExists(ctx context.Context, name string) (bool, error) {
	return tableExistsQuery(ctx, s.DB, s.Dialect(), name)
}

type queryRower interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func tableExistsQuery(ctx context.Context, q queryRower, dialect Dialect, name string) (bool, error) {
	var exists bool
	var err error
	if dialect == DialectPostgres {
		err = q.QueryRowContext(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM information_schema.tables
				WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name = ?
			)`, name).Scan(&exists)
	} else {
		err = q.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?)`, name).Scan(&exists)
	}
	return exists, err
}

func (s *storeCore) Backup(ctx context.Context, outPath string) error {
	if s.IsPostgres() {
		return s.exportToSQLiteSnapshot(ctx, outPath)
	}
	// A private staging directory keeps incomplete backups out of the final location.
	dir, err := os.MkdirTemp(filepath.Dir(outPath), ".checkin-backup-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	snapshot := filepath.Join(dir, "snapshot.sqlite")
	if _, err := s.DB.ExecContext(ctx, "VACUUM INTO ?", snapshot); err != nil {
		return err
	}
	if err := os.Chmod(snapshot, 0600); err != nil {
		return err
	}
	// Publish atomically without replacing a live database or an existing backup.
	return os.Link(snapshot, outPath)
}

// CheckForeignKeys verifies referential integrity. SQLite runs PRAGMA
// foreign_key_check; PostgreSQL enforces foreign keys transactionally at write time.
func (s *storeCore) CheckForeignKeys(ctx context.Context) error {
	if s.IsPostgres() {
		return s.DB.PingContext(ctx)
	}
	rows, err := s.DB.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	defer rows.Close()
	if rows.Next() {
		return errors.New("database has a broken foreign key reference")
	}
	return rows.Err()
}
