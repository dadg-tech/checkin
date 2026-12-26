package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"checkin/server/internal/store"

	"filippo.io/age"
)

func Create(ctx context.Context, db backupSource, dataDir, outPath string, stdout io.Writer, recipients []age.Recipient) error {
	databaseOnly := strings.HasSuffix(outPath, ".sqlite.age") || strings.HasSuffix(outPath, ".db.age")
	if outPath != "-" && !databaseOnly && !strings.HasSuffix(outPath, ".tar.gz.age") {
		return errors.New("backup output must be .tar.gz.age, .sqlite.age, .db.age, or -")
	}

	if outPath == "-" {
		return writeEncrypted(ctx, db, dataDir, stdout, recipients, false)
	}
	parent := filepath.Dir(outPath)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return err
	}
	stageDir, err := os.MkdirTemp(parent, ".checkin-archive-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)

	stagedArchive := filepath.Join(stageDir, "backup.age")
	f, err := os.OpenFile(stagedArchive, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	writeErr := writeEncrypted(ctx, db, dataDir, f, recipients, databaseOnly)
	if err := errors.Join(writeErr, f.Sync(), f.Close()); err != nil {
		return err
	}
	return os.Link(stagedArchive, outPath)
}

func writeEncrypted(ctx context.Context, db backupSource, dataDir string, output io.Writer, recipients []age.Recipient, databaseOnly bool) error {
	encrypted, err := age.Encrypt(output, recipients...)
	if err != nil {
		return fmt.Errorf("encrypt backup: %w", err)
	}
	stageDir, err := os.MkdirTemp("", ".checkin-snapshot-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)

	sourcePath := filepath.Join(stageDir, "source.sqlite")
	if err := db.Backup(ctx, sourcePath); err != nil {
		return fmt.Errorf("snapshot database: %w", err)
	}
	snapshot, err := store.Open(ctx, sourcePath)
	if err != nil {
		return fmt.Errorf("open database snapshot: %w", err)
	}
	defer snapshot.Database().Close()
	if err := discardCredentials(ctx, snapshot); err != nil {
		return fmt.Errorf("discard snapshot credentials: %w", err)
	}
	compactPath := filepath.Join(stageDir, dbFileName)
	if err := snapshot.Backup(ctx, compactPath); err != nil {
		return fmt.Errorf("compact database snapshot: %w", err)
	}
	if databaseOnly {
		f, err := os.Open(compactPath)
		if err != nil {
			return err
		}
		defer f.Close()
		if _, err := io.Copy(encrypted, f); err != nil {
			return err
		}
	} else if err := writeArchive(ctx, snapshot, compactPath, dataDir, encrypted); err != nil {
		return err
	}
	return encrypted.Close()
}
