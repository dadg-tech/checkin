package uploads

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"

	"checkin/server/internal/domain"
)

const (
	envelopeMagic       = "CHKNENC\x01"
	maxKeyIDLen         = 32
	nonceSize           = 12
	MaxEnvelopeOverhead = len(envelopeMagic) + 1 + maxKeyIDLen + nonceSize + 16
	maxEncryptedBytes   = domain.MaxAttachmentBytes + MaxEnvelopeOverhead
)

var (
	ErrMissingKey        = errors.New("upload encryption key missing")
	ErrCorruptCiphertext = errors.New("corrupt upload ciphertext")
	keyIDPattern         = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,32}$`)
)

type KeyRing struct {
	ActiveID string
	Keys     map[string][32]byte
}

func ParseKeyRing(spec string) (*KeyRing, error) {
	if strings.TrimSpace(spec) == "" {
		return nil, nil
	}
	ring := &KeyRing{Keys: make(map[string][32]byte)}
	for i, entry := range strings.Split(spec, ",") {
		id, encoded, ok := strings.Cut(strings.TrimSpace(entry), ":")
		if !ok || !keyIDPattern.MatchString(id) {
			return nil, fmt.Errorf("invalid upload encryption key ID at entry %d", i+1)
		}
		if _, exists := ring.Keys[id]; exists {
			return nil, fmt.Errorf("duplicate upload encryption key ID %q", id)
		}
		key, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if err != nil {
			key, err = base64.RawStdEncoding.Strict().DecodeString(encoded)
		}
		if err != nil || len(key) != 32 {
			return nil, fmt.Errorf("upload encryption key %q must encode 32 bytes", id)
		}
		ring.Keys[id] = [32]byte(key)
		if i == 0 {
			ring.ActiveID = id
		}
	}
	return ring, nil
}

// LoadKeyRing prefers an explicitly configured file over an environment value.
func LoadKeyRing(envVal, filePath string) (*KeyRing, error) {
	if filePath == "" {
		return ParseKeyRing(envVal)
	}
	data, err := os.ReadFile(filePath)
	if err != nil {
		return nil, fmt.Errorf("read upload encryption key file: %w", err)
	}
	ring, err := ParseKeyRing(string(data))
	if err == nil && ring == nil {
		return nil, errors.New("upload encryption key file is empty")
	}
	return ring, err
}

type encryptedStore struct {
	Store
	ring *KeyRing
}

func WrapEncrypted(inner Store, ring *KeyRing) Store {
	return encryptedStore{Store: inner, ring: ring}
}

func (s encryptedStore) aead(id string) (cipher.AEAD, error) {
	key, ok := s.ring.Keys[id]
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrMissingKey, id)
	}
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (s encryptedStore) Put(key string, src io.Reader, maxBytes int64) (int64, error) {
	if s.ring == nil {
		if disk, ok := s.Store.(local); ok {
			if err := rejectEncryptionMarker(disk.dir); err != nil {
				return 0, err
			}
		}
		return s.Store.Put(key, src, maxBytes)
	}
	if maxBytes < 0 {
		return 0, ErrTooLarge
	}
	maxBytes = min(maxBytes, domain.MaxAttachmentBytes)
	id := s.ring.ActiveID
	if !keyIDPattern.MatchString(id) {
		return 0, errors.New("invalid active upload encryption key ID")
	}
	aead, err := s.aead(id)
	if err != nil {
		return 0, err
	}
	plain, err := io.ReadAll(io.LimitReader(src, maxBytes+1))
	if err != nil {
		return 0, err
	}
	size := int64(len(plain))
	if size > maxBytes {
		return 0, ErrTooLarge
	}

	header := envelopeMagic + string(byte(len(id))) + id
	envelope := make([]byte, len(header)+nonceSize, len(header)+nonceSize+len(plain)+aead.Overhead())
	copy(envelope, header)
	nonce := envelope[len(header):]
	if _, err := rand.Read(nonce); err != nil {
		return 0, err
	}
	envelope = aead.Seal(envelope, nonce, plain, []byte(header+key))
	// Persist the marker before publishing any ciphertext.
	if disk, ok := s.Store.(local); ok {
		if err := MarkEncryptionEnabled(disk.dir); err != nil {
			return 0, err
		}
	}
	overhead := int64(len(envelope)) - size
	if _, err := s.Store.Put(key, bytes.NewReader(envelope), maxBytes+overhead); err != nil {
		return 0, err
	}
	return size, nil
}

type memoryFile struct{ *bytes.Reader }

func (memoryFile) Close() error { return nil }

func (s encryptedStore) Open(key string) (File, error) {
	file, err := s.Store.Open(key)
	if err != nil {
		return nil, err
	}
	plain, encrypted, err := s.decodeEnvelope(file, key)
	if err == nil && !encrypted {
		if _, err = file.Seek(0, io.SeekStart); err == nil {
			return file, nil
		}
	}
	file.Close()
	if err != nil {
		return nil, err
	}
	return memoryFile{bytes.NewReader(plain)}, nil
}

// EncryptedSize authenticates an envelope read from an already opened file.
func EncryptedSize(file io.Reader, key string, ring *KeyRing) (size int64, encrypted bool, err error) {
	plaintext, encrypted, err := (encryptedStore{ring: ring}).decodeEnvelope(file, key)
	return int64(len(plaintext)), encrypted, err
}

func (s encryptedStore) decodeEnvelope(file io.Reader, key string) ([]byte, bool, error) {
	id, err := readKeyID(file)
	encrypted := id != "" || errors.Is(err, ErrCorruptCiphertext)
	if encrypted && s.ring == nil {
		return nil, true, ErrMissingKey
	}
	if err != nil || !encrypted {
		return nil, encrypted, err
	}
	aead, err := s.aead(id)
	if err != nil {
		return nil, true, err
	}
	var nonce [nonceSize]byte
	if _, err := io.ReadFull(file, nonce[:]); err != nil {
		return nil, true, fmt.Errorf("%w: read nonce: %w", ErrCorruptCiphertext, err)
	}
	limit := maxEncryptedBytes - len(envelopeMagic) - 1 - len(id) - nonceSize
	sealed, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil {
		return nil, true, err
	}
	if len(sealed) > limit || len(sealed)-aead.Overhead() > domain.MaxAttachmentBytes {
		return nil, true, ErrTooLarge
	}
	header := envelopeMagic + string(byte(len(id))) + id
	plain, err := aead.Open(sealed[:0], nonce[:], sealed, []byte(header+key))
	if err != nil {
		return nil, true, ErrCorruptCiphertext
	}
	return plain, true, nil
}

// Inspect reads the encryption header without decrypting the file.
func Inspect(inner Store, key string) (encrypted bool, keyID string, err error) {
	file, err := inner.Open(key)
	if err != nil {
		return false, "", err
	}
	defer file.Close()
	id, err := readKeyID(file)
	return id != "" || errors.Is(err, ErrCorruptCiphertext), id, err
}

func readKeyID(r io.Reader) (string, error) {
	var magic [len(envelopeMagic)]byte
	_, err := io.ReadFull(r, magic[:])
	switch {
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "", nil
	case err != nil:
		return "", err
	case string(magic[:]) != envelopeMagic:
		return "", nil
	}

	var size [1]byte
	if _, err := io.ReadFull(r, size[:]); err != nil || size[0] == 0 || size[0] > maxKeyIDLen {
		return "", ErrCorruptCiphertext
	}
	var id [maxKeyIDLen]byte
	if _, err := io.ReadFull(r, id[:size[0]]); err != nil || !keyIDPattern.Match(id[:size[0]]) {
		return "", ErrCorruptCiphertext
	}
	return string(id[:size[0]]), nil
}
