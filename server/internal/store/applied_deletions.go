package store

import (
	"context"
	"errors"

	"checkin/server/internal/accountdeletion"
)

// LoadAppliedDeletionRegistry verifies that every deletion recorded in the
// database is present in the current registry before serving. Deleted identifiers
// may sign up again later, so no runtime denylist is installed.
func (s *OpsRepo) LoadAppliedDeletionRegistry(ctx context.Context, registry *accountdeletion.Registry) error {
	if err := s.RequireDeletionRegistry(ctx, registry); err != nil {
		return err
	}
	// RequireDeletionRegistry checked every DB digest against the registry.
	// Both sets have unique keys, so equal cardinality also proves the reverse.
	var applied int
	var pending bool
	if err := s.DB.QueryRowContext(ctx, `SELECT count(*), EXISTS(SELECT 1 FROM account_deletion_files) FROM account_deletion_applied`).Scan(&applied, &pending); err != nil {
		return err
	}
	if pending || registry != nil && applied != len(registry.Entries) {
		return errors.New("unapplied account deletions")
	}
	return nil
}
