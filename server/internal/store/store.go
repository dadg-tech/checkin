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

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

var ErrNotFound = errors.New("record not found")

type Store struct {
	summaryReaders  *sql.DB
	analyticsReader *sql.DB
	readDSN         string
	inviteKey       string
	DB              *sql.DB
	ownerTelegramID int64
	envWhitelist    map[int64]bool
	covers          bmwcover.Manifest
}

func (s *Store) SetOwnerTelegramID(id int64) {
	if s != nil {
		s.ownerTelegramID = id
	}
}

// SetWhitelistTelegramIDs sets process-only grants before serving any requests.
// The database flag belongs to manual grants and survives configuration changes.
func (s *Store) SetWhitelistTelegramIDs(ids []int64) {
	s.envWhitelist = make(map[int64]bool, len(ids))
	for _, id := range ids {
		if id > 0 {
			s.envWhitelist[id] = true
		}
	}
}

func (s *Store) IsWhitelistLocked(telegramID int64) bool {
	return telegramID > 0 && (telegramID == s.ownerTelegramID || s.envWhitelist[telegramID])
}

// Open expects the parent directory to exist.
func Open(ctx context.Context, path string) (*Store, error) {
	return open(ctx, path, false)
}

func OpenBackupSource(ctx context.Context, path string) (*Store, error) {
	return open(ctx, path, true)
}

func open(ctx context.Context, path string, readOnly bool) (*Store, error) {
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
		return &Store{DB: db}, nil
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
	return &Store{DB: db, readDSN: dsn.String(), inviteKey: rand.Text(), covers: bmwcover.Pilot()}, nil
}

// EnableSummaryReaders is called once after migration, before serving requests.
// Keep CLI operations and backups on their original single connection.
func (s *Store) EnableSummaryReaders(ctx context.Context) error {
	return s.enableReaders(ctx, &s.summaryReaders, 2)
}

// EnableAnalyticsReader gives cross-account reports one dedicated WAL reader.
// Concurrent reports wait for it under their request context without occupying
// the writer or either of the interactive summary connections.
func (s *Store) EnableAnalyticsReader(ctx context.Context) error {
	return s.enableReaders(ctx, &s.analyticsReader, 1)
}

func (s *Store) enableReaders(ctx context.Context, pool **sql.DB, limit int) error {
	if *pool != nil {
		return nil
	}
	if s.readDSN == "" {
		return errors.New("missing SQLite reader DSN")
	}
	readers, err := sql.Open("sqlite", s.readDSN)
	if err != nil {
		return err
	}
	readers.SetMaxOpenConns(limit)
	if err = readers.PingContext(ctx); err != nil {
		readers.Close()
		return err
	}
	*pool = readers
	return nil
}

func (s *Store) Close() error {
	var err error
	if s.summaryReaders != nil {
		err = s.summaryReaders.Close()
	}
	if s.analyticsReader != nil {
		err = errors.Join(err, s.analyticsReader.Close())
	}
	return errors.Join(err, s.DB.Close())
}

func (s *Store) Migrate(ctx context.Context) error {
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, s.DB, files)
	if err != nil {
		return err
	}
	_, err = provider.Up(ctx)
	return err
}

func (s *Store) Backup(ctx context.Context, outPath string) error {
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
