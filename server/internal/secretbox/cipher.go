package secretbox

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
)

const (
	version = "v1."
	keySize = 32
)

var (
	ErrInvalidKey        = errors.New("secretbox: invalid secret key")
	ErrKeyMissing        = errors.New("secretbox: secret key is not configured")
	ErrCiphertextInvalid = errors.New("secretbox: ciphertext is invalid")
)

// Cipher encrypts bytes using AES-256-GCM. Its v1 envelope stores the nonce
// before the ciphertext and authenticates the version as additional data.
type Cipher struct {
	aead cipher.AEAD
}

// ParseKey reads one base64-encoded 32-byte key. A blank value returns a nil cipher.
func ParseKey(spec string) (*Cipher, error) {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return nil, nil
	}
	for _, encoding := range []*base64.Encoding{
		base64.StdEncoding.Strict(),
		base64.RawStdEncoding.Strict(),
		base64.RawURLEncoding.Strict(),
	} {
		if raw, err := encoding.DecodeString(spec); err == nil {
			return NewCipher(raw)
		}
	}
	return nil, ErrInvalidKey
}

func NewCipher(key []byte) (*Cipher, error) {
	if len(key) != keySize {
		return nil, ErrInvalidKey
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Cipher{aead: aead}, nil
}

func (c *Cipher) Seal(plain []byte) (string, error) {
	if c == nil || c.aead == nil {
		return "", ErrKeyMissing
	}
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := c.aead.Seal(nonce, nonce, plain, []byte(version))
	return version + base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (c *Cipher) Open(blob string) ([]byte, error) {
	blob = strings.TrimSpace(blob)
	if blob == "" {
		return nil, ErrCiphertextInvalid
	}
	if c == nil || c.aead == nil {
		return nil, ErrKeyMissing
	}
	encoded, ok := strings.CutPrefix(blob, version)
	if !ok {
		return nil, ErrCiphertextInvalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	nonceSize := c.aead.NonceSize()
	if err != nil || len(raw) < nonceSize+c.aead.Overhead() {
		return nil, ErrCiphertextInvalid
	}
	plain, err := c.aead.Open(nil, raw[:nonceSize], raw[nonceSize:], []byte(version))
	if err != nil {
		return nil, ErrCiphertextInvalid
	}
	return plain, nil
}
