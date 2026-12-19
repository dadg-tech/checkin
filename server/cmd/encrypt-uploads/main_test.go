package main

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"checkin/server/internal/maintenancelock"
	"checkin/server/internal/uploads"
)

func TestEncryptUploads(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	dir := filepath.Join(dataDir, "uploads")
	raw := uploads.NewLocal(dir)
	oldSpec := "old:" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))
	newSpec := "new:" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32))
	old, err := uploads.ParseKeyRing(oldSpec)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []struct {
		key   string
		store uploads.Store
	}{
		{"users/1/plain", raw},
		{"users/1/old", uploads.WrapEncrypted(raw, old)},
	} {
		if _, err := item.store.Put(item.key, strings.NewReader("data"), 4); err != nil {
			t.Fatal(err)
		}
	}
	keysFile := filepath.Join(t.TempDir(), "keys")
	if err := os.WriteFile(keysFile, []byte(newSpec+","+oldSpec), 0600); err != nil {
		t.Fatal(err)
	}
	read := func(key string) []byte {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(key)))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	call := func(mode string) (string, error) {
		var out bytes.Buffer
		err := run([]string{"-dir", dir, "-keys-file", keysFile, "-mode", mode}, func(string) string { return "" }, &out)
		return out.String(), err
	}
	if out, err := call("plan"); err != nil || !strings.Contains(out, "planned=2") || string(read("users/1/plain")) != "data" {
		t.Fatalf("plan: %s %v", out, err)
	}
	if _, err := call("verify"); err == nil {
		t.Fatal("verify accepted plaintext")
	}
	lock, err := maintenancelock.Acquire(filepath.Join(dataDir, maintenancelock.Filename), syscall.LOCK_SH)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := call("apply"); err == nil || !strings.Contains(err.Error(), "stop the server") {
		t.Errorf("apply with live server lock: %v", err)
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}

	if out, err := call("apply"); err != nil || !strings.Contains(out, "planned=2") {
		t.Fatalf("apply: %s %v", out, err)
	}
	keys := []string{"users/1/plain", "users/1/old"}
	for _, key := range keys {
		if encrypted, id, err := uploads.Inspect(raw, key); err != nil || !encrypted || id != "new" {
			t.Fatalf("%s: encrypted=%t id=%s err=%v", key, encrypted, id, err)
		}
	}
	saved := read(keys[0])
	if out, err := call("apply"); err != nil || !strings.Contains(out, "planned=0") || !bytes.Equal(saved, read(keys[0])) {
		t.Fatalf("repeat apply: %s %v", out, err)
	}
	if out, err := call("verify"); err != nil || !strings.Contains(out, "verified=2") {
		t.Fatalf("verify: %s %v", out, err)
	}
	staging := filepath.Join(dir, ".att-upload-test")
	if err := os.WriteFile(staging, []byte("data"), 0600); err != nil {
		t.Fatal(err)
	}
	if out, err := call("verify"); err == nil || !strings.Contains(out, `leftover staging file ".att-upload-test"`) {
		t.Fatalf("verify with staging: %s %v", out, err)
	}
	if err := os.Remove(staging); err != nil {
		t.Fatal(err)
	}

	saved[len(saved)-1] ^= 1
	if err := os.WriteFile(filepath.Join(dir, keys[0]), saved, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := call("verify"); err == nil {
		t.Fatal("verify accepted damaged ciphertext")
	}
}
