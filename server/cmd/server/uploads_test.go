package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/uploads"
)

func TestServerRefusesEncryptedUploadsWithoutKeys(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	dir := filepath.Join(dataDir, "uploads")
	ring := &uploads.KeyRing{ActiveID: "test", Keys: map[string][32]byte{"test": {1}}}
	if _, err := uploads.WrapEncrypted(uploads.NewLocal(dir), ring).Put("attachment", strings.NewReader("data"), 4); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, uploads.EncryptionMarker)); err != nil {
		t.Fatalf("encrypted write did not create a marker: %v", err)
	}
	check := func() {
		t.Helper()
		err := run(t.Context(), []string{"api"}, testEnv{"DATA_DIR": dataDir}.get)
		if !errors.Is(err, uploads.ErrMissingKey) {
			t.Fatalf("startup: %v, want %v", err, uploads.ErrMissingKey)
		}
	}
	check()
	if err := os.Remove(filepath.Join(dir, uploads.EncryptionMarker)); err != nil {
		t.Fatal(err)
	}
	check()
	if err := uploads.MarkEncryptionEnabled(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "attachment")); err != nil {
		t.Fatal(err)
	}
	check()
}
