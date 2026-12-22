package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/backup"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"

	"filippo.io/age"
)

func createBackup(ctx context.Context, output, dataDir string, getenv func(string) string) error {
	recipients, err := age.ParsePostQuantumRecipients(strings.NewReader(getenv("CHECKIN_BACKUP_RECIPIENTS")))
	if err != nil {
		return errors.New("CHECKIN_BACKUP_RECIPIENTS must contain age post-quantum public keys")
	}
	if preflight := getenv("CHECKIN_PREFLIGHT_RECIPIENT"); preflight != "" {
		recipient, err := age.ParseHybridRecipient(preflight)
		if err != nil {
			return errors.New("invalid preflight age recipient")
		}
		recipients = append(recipients, recipient)
	}
	db, err := store.OpenBackupSource(ctx, store.ResolveTarget(dataDir, getenv("DATABASE_URL")))
	if err != nil {
		return err
	}
	defer db.Close()
	return backup.Create(ctx, db, dataDir, output, os.Stdout, recipients)
}

func restoreBackup(ctx context.Context, args []string, dataDir string, getenv func(string) string) error {
	flags := flag.NewFlagSet("restore", flag.ContinueOnError)
	fresh := flags.Bool("new-instance", false, "atomically restore encrypted data to a new DATA_DIR")
	force := flags.Bool("force", false, "replace the database of a stopped instance")
	registryPath := flags.String("deletion-registry", "", "path to the source instance's current deletion registry")
	legacyOwner := flags.Int64("legacy-owner", 0, "verified original Telegram owner of an unclaimed legacy garage")
	legacy := flags.Bool("legacy-plaintext", false, "import an old unencrypted tar.gz backup")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 1 || flags.Arg(0) == "" || *legacyOwner < 0 {
		return errors.New("usage: checkin restore [--new-instance | --force] [--legacy-plaintext] [--deletion-registry path] [--legacy-owner id] <archive-path|->")
	}
	var ring *uploads.KeyRing
	if *fresh {
		if *force || *legacy || *registryPath == "" || getenv("DATA_DIR") == "" {
			return errors.New("--new-instance requires explicit DATA_DIR, an encrypted archive and --deletion-registry, without --force")
		}
		var err error
		ring, err = uploads.LoadKeyRing(getenv("UPLOAD_ENCRYPTION_KEYS"), getenv("UPLOAD_ENCRYPTION_KEYS_FILE"))
		if err != nil {
			return err
		}
	} else {
		lock, err := lockDataDir(dataDir, false)
		if err != nil {
			return err
		}
		defer lock.Close()
	}
	var input io.Reader = os.Stdin
	if flags.Arg(0) != "-" {
		f, err := os.Open(flags.Arg(0))
		if err != nil {
			return err
		}
		defer f.Close()
		input = f
	}
	if !*legacy {
		identityPath := getenv("CHECKIN_BACKUP_IDENTITY_FILE")
		if identityPath == "" {
			return errors.New("CHECKIN_BACKUP_IDENTITY_FILE is required for encrypted restore")
		}
		keys, err := os.Open(identityPath)
		if err != nil {
			return err
		}
		defer keys.Close()
		identities, err := age.ParseIdentities(keys)
		if err != nil {
			return errors.New("invalid age identity file")
		}
		input, err = age.Decrypt(input, identities...)
		if err != nil {
			return fmt.Errorf("decrypt backup: %w", err)
		}
	}
	var registry *accountdeletion.Registry
	var err error
	if !*fresh {
		registry, err = loadLocalRegistry(dataDir)
		if err != nil {
			return err
		}
	}
	if *registryPath != "" {
		registry, err = accountdeletion.Load(*registryPath)
		if err != nil {
			return fmt.Errorf("load current deletion registry: %w", err)
		}
	}
	report, err := backup.RestoreArchive(ctx, input, dataDir, backup.RestoreOptions{
		NewInstance:           *fresh,
		UploadKeys:            ring,
		Force:                 *force,
		Registry:              registry,
		LegacyOwnerTelegramID: *legacyOwner,
		DatabaseURL:           strings.TrimSpace(getenv("DATABASE_URL")),
	})
	if err != nil {
		return fmt.Errorf("restore backup: %w", err)
	}
	slog.Info("backup restored", "dataDir", dataDir, "files", report.FilesRestored, "attachmentsVerified", report.AttachmentsVerified, "deletedAccounts", report.AccountsRemoved)
	return nil
}
