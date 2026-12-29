package webhooks

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"

	"checkin/server/internal/secretbox"
)

// SignatureHeader carries the HMAC-SHA256 hex digest of the exact request body.
const SignatureHeader = "X-Checkin-Signature"

var (
	ErrInvalidKey        = secretbox.ErrInvalidKey
	ErrKeyMissing        = secretbox.ErrKeyMissing
	ErrCiphertextInvalid = secretbox.ErrCiphertextInvalid
)

// Cipher encrypts webhook signing secrets at rest.
type Cipher struct {
	box *secretbox.Cipher
}

// ParseKey reads one base64-encoded 32-byte key. An empty value disables
// webhook secret storage and returns a nil cipher without an error.
func ParseKey(spec string) (*Cipher, error) {
	box, err := secretbox.ParseKey(spec)
	if box == nil {
		return nil, err
	}
	return &Cipher{box: box}, nil
}

func NewCipher(key []byte) (*Cipher, error) {
	box, err := secretbox.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return &Cipher{box: box}, nil
}

// Seal encrypts a nonempty webhook secret and returns an authenticated envelope.
func (c *Cipher) Seal(secret string) (string, error) {
	if secret == "" {
		return "", errors.New("webhooks: empty secret")
	}
	if c == nil {
		return "", ErrKeyMissing
	}
	return c.box.Seal([]byte(secret))
}

// Open reverses Seal.
func (c *Cipher) Open(blob string) (string, error) {
	if strings.TrimSpace(blob) == "" {
		return "", ErrCiphertextInvalid
	}
	if c == nil {
		return "", ErrKeyMissing
	}
	plain, err := c.box.Open(blob)
	return string(plain), err
}

// GenerateSecret returns a random signing secret shown once at creation.
func GenerateSecret() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return "whsec_" + hex.EncodeToString(raw[:]), nil
}

// Sign returns the value for X-Checkin-Signature: sha256=<hex>.
func Sign(secret string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// VerifySignature checks a signature header in constant time.
func VerifySignature(secret string, body []byte, header string) bool {
	expected := Sign(secret, body)
	return hmac.Equal([]byte(expected), []byte(header))
}
