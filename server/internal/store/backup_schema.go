package store

import (
	"context"
	"fmt"
	"io/fs"

	"github.com/pressly/goose/v3"
)

// RequireSupportedBackupSchema rejects a down-level destination before it can
// publish an archive containing newer tables and unknown credential formats.
func (s *Store) RequireSupportedBackupSchema(ctx context.Context) error {
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, s.DB, files)
	if err != nil {
		return err
	}
	current, target, err := provider.GetVersions(ctx)
	if err != nil {
		return err
	}
	if current > target {
		return fmt.Errorf("backup schema %d requires a newer Check-in release (supported through %d)", current, target)
	}
	return nil
}
