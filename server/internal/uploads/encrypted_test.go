package uploads

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"path/filepath"
	"testing"
)

func TestEncryptedStore(t *testing.T) {
	t.Parallel()
	raw := NewLocal(t.TempDir())
	spec := "k1:" + base64.RawStdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))
	first, err := ParseKeyRing(spec)
	if err != nil {
		t.Fatal(err)
	}
	secondSpec := "k2:" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32))
	rotated, err := ParseKeyRing(secondSpec + "," + spec)
	if err != nil {
		t.Fatal(err)
	}
	noFallback, err := ParseKeyRing(secondSpec)
	if err != nil {
		t.Fatal(err)
	}
	put := func(store Store, key string, data []byte) {
		t.Helper()
		n, err := store.Put(key, bytes.NewReader(data), int64(len(data)))
		if err != nil || n != int64(len(data)) {
			t.Fatalf("put %q: %d bytes, %v", key, n, err)
		}
	}
	read := func(store Store, key string) []byte {
		t.Helper()
		f, err := store.Open(key)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		data, err := io.ReadAll(f)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	checkOpenError := func(store Store, key string, want error) {
		t.Helper()
		file, err := store.Open(key)
		if file != nil {
			file.Close()
		}
		if !errors.Is(err, want) {
			t.Fatalf("open %q: %v, want %v", key, err, want)
		}
	}
	plain := []byte("attachment contents")
	put(raw, "a/legacy", plain[:4])
	old := WrapEncrypted(raw, first)
	put(old, "a/photo", plain)
	encoded := read(raw, "a/photo")
	if !bytes.HasPrefix(encoded, []byte(envelopeMagic)) || bytes.Contains(encoded, plain) {
		t.Fatal("missing encrypted envelope")
	}
	store := WrapEncrypted(raw, rotated)
	if !bytes.Equal(read(store, "a/photo"), plain) || !bytes.Equal(read(store, "a/legacy"), plain[:4]) {
		t.Fatal("plaintext differs")
	}
	put(store, "a/new", plain)
	if encrypted, id, err := Inspect(raw, "a/new"); err != nil || !encrypted || id != "k2" {
		t.Fatalf("inspect: %t %q %v", encrypted, id, err)
	}
	checkOpenError(WrapEncrypted(raw, nil), "a/photo", ErrMissingKey)
	checkOpenError(WrapEncrypted(raw, noFallback), "a/photo", ErrMissingKey)
	oversized := make([]byte, maxEncryptedBytes+1)
	copy(oversized, encoded)
	put(raw, "a/oversized", oversized)
	checkOpenError(store, "a/oversized", ErrTooLarge)
	put(raw, "b/photo", encoded)
	checkOpenError(store, "b/photo", ErrCorruptCiphertext)
	encoded[len(encoded)-1] ^= 1
	put(raw, "a/photo", encoded)
	checkOpenError(store, "a/photo", ErrCorruptCiphertext)
	if _, err := store.Put("a/new", bytes.NewReader(plain), 1); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("oversize put: %v", err)
	}
	if !bytes.Equal(read(store, "a/new"), plain) {
		t.Fatal("oversize put replaced existing file")
	}
}

func TestKeyRingConfiguration(t *testing.T) {
	t.Parallel()
	key := base64.StdEncoding.EncodeToString(make([]byte, 32))
	for _, spec := range []string{"id:not-base64", "id:AA==", "bad id:" + key, "id:" + key + ",id:" + key} {
		if _, err := ParseKeyRing(spec); err == nil {
			t.Fatalf("accepted invalid key ring %q", spec)
		}
	}
	if ring, err := ParseKeyRing(""); err != nil || ring != nil {
		t.Fatalf("empty environment value: %v %v", ring, err)
	}
	if _, err := LoadKeyRing("id:"+key, filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("configured key file error should block fallback")
	}
}
