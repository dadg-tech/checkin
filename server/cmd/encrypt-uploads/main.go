package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"checkin/server/internal/domain"
	"checkin/server/internal/maintenancelock"
	"checkin/server/internal/uploads"
)

func main() {
	if err := run(os.Args[1:], os.Getenv, os.Stdout); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, getenv func(string) string, out io.Writer) error {
	flags := flag.NewFlagSet("encrypt-uploads", flag.ContinueOnError)
	dir := flags.String("dir", "", "uploads directory (stop all upload writers before apply)")
	keysFile := flags.String("keys-file", getenv("UPLOAD_ENCRYPTION_KEYS_FILE"), "read upload encryption keys from this file")
	lockFile := flags.String("lock-file", "", "maintenance lock path (defaults to .maintenance.lock next to the uploads directory)")
	mode := flags.String("mode", "plan", "plan, apply or verify")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *dir == "" || flags.NArg() != 0 || (*mode != "plan" && *mode != "apply" && *mode != "verify") {
		return errors.New("expected -dir and -mode plan, apply or verify")
	}
	root, err := filepath.Abs(*dir)
	if err != nil {
		return err
	}
	info, err := os.Lstat(root)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("-dir must be a directory")
	}
	ring, err := uploads.LoadKeyRing(getenv("UPLOAD_ENCRYPTION_KEYS"), *keysFile)
	if err != nil {
		return err
	}
	if ring == nil {
		return errors.New("configure upload encryption keys")
	}
	if *mode == "apply" {
		if *lockFile == "" {
			*lockFile = filepath.Join(filepath.Dir(root), maintenancelock.Filename)
		}
		lock, err := maintenancelock.Acquire(*lockFile, syscall.LOCK_EX)
		if err != nil {
			return err
		}
		defer lock.Close()
	}
	inner := uploads.NewLocal(root)
	store := uploads.WrapEncrypted(inner, ring)
	var pending []string
	var verified, plaintext, staging int
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		key := filepath.ToSlash(rel)
		if key != "." && strings.HasPrefix(entry.Name(), ".att-upload-") {
			staging++
			if _, err := fmt.Fprintf(out, "leftover staging file %q\n", key); err != nil {
				return err
			}
		}
		if !entry.Type().IsRegular() || strings.HasPrefix(entry.Name(), ".att-upload-") || key == uploads.EncryptionMarker {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.Size() > int64(domain.MaxAttachmentBytes+uploads.MaxEnvelopeOverhead) {
			return fmt.Errorf("%q: %w", key, uploads.ErrTooLarge)
		}
		encrypted, id, err := uploads.Inspect(inner, key)
		if err != nil {
			return fmt.Errorf("%q: %w", key, err)
		}
		if _, err := readUpload(store, key); err != nil {
			return fmt.Errorf("%q: %w", key, err)
		}
		if encrypted {
			verified++
		} else {
			plaintext++
		}
		if *mode != "verify" && id != ring.ActiveID {
			pending = append(pending, key)
			_, err = fmt.Fprintf(out, "pending %q key=%q\n", key, id)
		}
		return err
	})
	if err != nil {
		return err
	}
	if *mode == "verify" && (plaintext != 0 || staging != 0) {
		return fmt.Errorf("verify: %d plaintext files, %d leftover staging files, %d encrypted files verified", plaintext, staging, verified)
	}
	if *mode == "apply" {
		for _, key := range pending {
			if err := rewrite(store, key); err != nil {
				return fmt.Errorf("%q: %w", key, err)
			}
		}
		if err := uploads.MarkEncryptionEnabled(root); err != nil {
			return err
		}
	}
	_, err = fmt.Fprintf(out, "mode=%s planned=%d verified=%d plaintext=%d\n", *mode, len(pending), verified, plaintext)
	return err
}

func readUpload(store uploads.Store, key string) ([]byte, error) {
	file, err := store.Open(key)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	plain, err := io.ReadAll(io.LimitReader(file, domain.MaxAttachmentBytes+1))
	if err != nil {
		return nil, err
	}
	if len(plain) > domain.MaxAttachmentBytes {
		return nil, uploads.ErrTooLarge
	}
	if len(plain) == 0 {
		return nil, errors.New("empty upload")
	}
	return plain, nil
}

func rewrite(store uploads.Store, key string) error {
	plain, err := readUpload(store, key)
	if err != nil {
		return err
	}
	if _, err := store.Put(key, bytes.NewReader(plain), int64(len(plain))); err != nil {
		return err
	}
	verified, err := readUpload(store, key)
	if err != nil {
		return err
	}
	if !bytes.Equal(verified, plain) {
		return errors.New("verification failed after rewrite")
	}
	return nil
}
