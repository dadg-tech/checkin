package accountdeletion

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const RegistryName = "account-deletions.json"

type Registry struct {
	Key     []byte               `json:"key"`
	Entries map[string]time.Time `json:"entries"`
}

func NewRegistry() *Registry {
	key := make([]byte, 32)
	rand.Read(key)
	return &Registry{Key: key, Entries: make(map[string]time.Time)}
}

func Load(path string) (*Registry, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		return nil, errors.New("deletion registry must be a regular file with mode 0600")
	}
	var registry Registry
	decoder := json.NewDecoder(f)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&registry); err != nil {
		return nil, fmt.Errorf("read deletion registry: %w", err)
	}
	if len(registry.Key) != 32 || registry.Entries == nil || decoder.Decode(new(any)) != io.EOF {
		return nil, errors.New("invalid deletion registry")
	}
	for digest, confirmed := range registry.Entries {
		raw, err := hex.DecodeString(digest)
		if err != nil || len(raw) != sha256.Size || digest != hex.EncodeToString(raw) || confirmed.IsZero() {
			return nil, errors.New("invalid deletion registry entry")
		}
	}
	return &registry, nil
}

func (r *Registry) Digest(telegramID int64) string {
	return r.digest(strconv.FormatInt(telegramID, 10))
}

// DigestDADG identifies an account that has no Telegram ID.
// The prefix keeps it apart from decimal Telegram IDs.
func (r *Registry) DigestDADG(issuer, subject string) string {
	return r.digest("dadg\x00" + issuer + "\x00" + subject)
}

func (r *Registry) digest(identity string) string {
	hash := hmac.New(sha256.New, r.Key)
	hash.Write([]byte(identity))
	return hex.EncodeToString(hash.Sum(nil))
}

func (r *Registry) Includes(previous *Registry) bool {
	if previous == nil {
		return true
	}
	if r == nil || !hmac.Equal(r.Key, previous.Key) {
		return false
	}
	for digest, confirmed := range previous.Entries {
		current, ok := r.Entries[digest]
		if !ok || current.Before(confirmed) {
			return false
		}
	}
	return true
}

func (r *Registry) Save(path string) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".deletions-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if err := json.NewEncoder(f).Encode(r); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(f.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
