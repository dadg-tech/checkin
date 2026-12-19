package uploads

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const EncryptionMarker = ".encryption-enabled"

func MarkEncryptionEnabled(dir string) error {
	info, err := os.Lstat(filepath.Join(dir, EncryptionMarker))
	if err == nil {
		if !info.Mode().IsRegular() {
			return errors.New("unsafe upload encryption marker")
		}
		// Another writer may have just renamed the marker and still be syncing.
		f, err := os.Open(dir)
		if err != nil {
			return err
		}
		return errors.Join(f.Sync(), f.Close())
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	_, err = NewLocal(dir).Put(EncryptionMarker, strings.NewReader("enabled\n"), 8)
	return err
}

func rejectEncryptionMarker(dir string) error {
	_, err := os.Lstat(filepath.Join(dir, EncryptionMarker))
	switch {
	case err == nil:
		return fmt.Errorf("%w: uploads are marked as encrypted", ErrMissingKey)
	case errors.Is(err, fs.ErrNotExist):
		return nil
	default:
		return err
	}
}

// CheckEncryptionConfig also detects envelopes written before markers existed.
func CheckEncryptionConfig(dir string, ring *KeyRing) error {
	if ring != nil {
		return nil
	}
	if err := rejectEncryptionMarker(dir); err != nil {
		return err
	}
	inner := NewLocal(dir)
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if path == dir {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			if err == nil && !entry.IsDir() {
				return errors.New("uploads root must be a directory")
			}
		}
		if err != nil {
			return err
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		encrypted, _, err := Inspect(inner, filepath.ToSlash(rel))
		if encrypted {
			return fmt.Errorf("%w: found an encrypted upload", ErrMissingKey)
		}
		// A live writer may remove or rename a staging file during startup.
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	})
}
