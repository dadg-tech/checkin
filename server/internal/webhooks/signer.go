package webhooks

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
)

const (
	cipherVersion = "v1."
	keySize       = 32
	nonceSize     = 12

	// SignatureHeader carries the HMAC-SHA256 hex digest of the exact request body.
	SignatureHeader = "X-Checkin-Signature"
)

var (
	ErrInvalidKey        = errors.New("webhooks: invalid secret key")
	ErrKeyMissing        = errors.New("webhooks: secret key is not configured")
	ErrCiphertextInvalid = errors.New("webhooks: encrypted secret is invalid")
)

// Cipher encrypts webhook signing secrets at rest with AES-256-GCM.
type Cipher struct {
	key [keySize]byte
}

// ParseKey reads one base64-encoded 32-byte key. An empty value disables
// webhook secret storage and returns a nil cipher without an error.
func ParseKey(spec string) (*Cipher, error) {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return nil, nil
	}
	var raw []byte
	var err error
	for _, encoding := range []*base64.Encoding{
		base64.StdEncoding.Strict(),
		base64.RawStdEncoding.Strict(),
		base64.RawURLEncoding.Strict(),
	} {
		raw, err = encoding.DecodeString(spec)
		if err == nil {
			break
		}
	}
	if err != nil {
		return nil, ErrInvalidKey
	}
	return NewCipher(raw)
}

func NewCipher(key []byte) (*Cipher, error) {
	if len(key) != keySize {
		return nil, ErrInvalidKey
	}
	var c Cipher
	copy(c.key[:], key)
	return &c, nil
}

func (c *Cipher) sealer() (cipher.AEAD, error) {
	block, err := aes.NewCipher(c.key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Seal encrypts a nonempty webhook secret and returns an authenticated envelope.
func (c *Cipher) Seal(secret string) (string, error) {
	if secret == "" {
		return "", errors.New("webhooks: empty secret")
	}
	if c == nil {
		return "", ErrKeyMissing
	}
	aead, err := c.sealer()
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := aead.Seal(nonce, nonce, []byte(secret), []byte(cipherVersion))
	return cipherVersion + base64.RawURLEncoding.EncodeToString(sealed), nil
}

// Open reverses Seal.
func (c *Cipher) Open(blob string) (string, error) {
	blob = strings.TrimSpace(blob)
	if blob == "" {
		return "", ErrCiphertextInvalid
	}
	if c == nil {
		return "", ErrKeyMissing
	}
	if !strings.HasPrefix(blob, cipherVersion) {
		return "", ErrCiphertextInvalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(blob, cipherVersion))
	if err != nil {
		return "", ErrCiphertextInvalid
	}
	aead, err := c.sealer()
	if err != nil {
		return "", err
	}
	if len(raw) < aead.NonceSize()+aead.Overhead() {
		return "", ErrCiphertextInvalid
	}
	plain, err := aead.Open(nil, raw[:aead.NonceSize()], raw[aead.NonceSize():], []byte(cipherVersion))
	if err != nil {
		return "", ErrCiphertextInvalid
	}
	return string(plain), nil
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
