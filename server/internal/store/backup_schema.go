package store

import (
	"context"
	"fmt"

	"github.com/pressly/goose/v3"
)

// RequireSupportedBackupSchema rejects a down-level destination before it can
// publish an archive containing newer tables and unknown credential formats.
func (s *OpsRepo) RequireSupportedBackupSchema(ctx context.Context) error {
	files, dialect, err := s.migrationFSAndDialect()
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(dialect, s.DB, files)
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
