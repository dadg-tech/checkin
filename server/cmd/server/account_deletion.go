package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/maintenancelock"
	"checkin/server/internal/store"
)

func lockDataDir(dataDir string, shared bool) (*os.File, error) {
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}
	mode := syscall.LOCK_EX
	if shared {
		mode = syscall.LOCK_SH
	}
	return maintenancelock.Acquire(filepath.Join(dataDir, maintenancelock.Filename), mode)
}

func loadLocalRegistry(dataDir string) (*accountdeletion.Registry, error) {
	registry, err := accountdeletion.Load(filepath.Join(dataDir, accountdeletion.RegistryName))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	return registry, err
}

// readDeletionDigest accepts a Telegram user ID or "dadg:" with a DADG ID subject.
func readDeletionDigest(ctx context.Context, db *store.Store, registry *accountdeletion.Registry, input io.Reader) (string, error) {
	const limit = 512
	raw, err := io.ReadAll(io.LimitReader(input, limit))
	if err != nil {
		return "", err
	}
	identity := strings.TrimSpace(string(raw))
	if len(raw) < limit {
		if subject, ok := strings.CutPrefix(identity, "dadg:"); ok && subject != "" {
			return db.DADGDeletionDigest(ctx, registry, subject)
		}
		if id, err := strconv.ParseInt(identity, 10, 64); err == nil && id > 0 {
			return registry.Digest(id), nil
		}
	}
	return "", errors.New("provide one verified positive Telegram user ID or dadg:<DADG ID subject> on stdin")
}

func runAccountDeletion(ctx context.Context, db *store.Store, dataDir, action string, input io.Reader, output io.Writer) error {
	path := filepath.Join(dataDir, accountdeletion.RegistryName)
	registry, err := loadLocalRegistry(dataDir)
	if err != nil {
		return err
	}
	if err := db.RequireDeletionRegistry(ctx, registry); err != nil {
		return err
	}
	if registry == nil {
		if action != "init" {
			return errors.New("initialize or recover the current deletion registry first")
		}
		return accountdeletion.NewRegistry().Save(path)
	}
	if action == "init" {
		return nil
	}
	var digest string
	if action == "confirm" {
		digest, err = readDeletionDigest(ctx, db, registry, input)
		if err != nil {
			return err
		}
		if err := db.RequireClaimedLegacyGarage(ctx); err != nil {
			return err
		}
		confirmedAt := time.Now().UTC()
		if previous, exists := registry.Entries[digest]; exists && !confirmedAt.After(previous) {
			confirmedAt = previous.Add(time.Nanosecond)
		}
		registry.Entries[digest] = confirmedAt
		if err := registry.Save(path); err != nil {
			return err
		}
	}

	report, err := db.ApplyAccountDeletions(ctx, registry, filepath.Join(dataDir, "uploads"))
	if err != nil {
		return err
	}
	activeStoreMsg := "account data removed and SQLite compacted"
	if db.IsPostgres() {
		if _, err := db.DB.ExecContext(ctx, "VACUUM"); err != nil {
			return err
		}
		activeStoreMsg = "account data removed and PostgreSQL vacuumed"
	} else {
		if _, err := db.DB.ExecContext(ctx, "VACUUM"); err != nil {
			return err
		}
		var busy, pages, checkpointed int
		if err := db.DB.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &pages, &checkpointed); err != nil {
			return err
		}
		if busy != 0 {
			return errors.New("SQLite WAL is busy, run account-deletion retry with the service stopped")
		}
	}
	if err := json.NewEncoder(output).Encode(struct {
		store.DeletionReport
		Operation    string    `json:"operation,omitempty"`
		ConfirmedAt  time.Time `json:"confirmedAt,omitzero"`
		ActiveStore  string    `json:"activeStore"`
		Support      string    `json:"support"`
		External     string    `json:"externalRecipients"`
		Retained     string    `json:"retainedForReview"`
		BackupCopies string    `json:"backupCopies"`
	}{
		DeletionReport: report,
		Operation:      digest,
		ConfirmedAt:    registry.Entries[digest],
		ActiveStore:    activeStoreMsg,
		Support:        "operator verification required",
		External:       "operator verification required",
		Retained:       "shared vehicle history, already transferred copies and operator exceptions require review",
		BackupCopies:   "excluded on restore; existing copies expire on the configured backup schedule",
	}); err != nil {
		return err
	}
	if report.FilesPending > 0 {
		return errors.New("file deletion pending, run account-deletion retry")
	}
	return nil
}
