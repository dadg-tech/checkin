package telemetry

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"strings"
)

const (
	cipherVersion   = "v1."
	keySize         = 32
	cipherNonceSize = 12
)

// Cipher encrypts connector credentials at rest with AES-256-GCM.
type Cipher struct {
	key [keySize]byte
}

// ParseKey reads one base64-encoded 32-byte key. An empty value disables
// credential storage and returns a nil cipher without an error.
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

// Seal serializes credentials as JSON and returns an authenticated envelope.
// Empty credentials produce an empty string so a connector can exist without
// secrets even when no key is configured.
func (c *Cipher) Seal(credentials Credentials) (string, error) {
	if len(credentials) == 0 {
		return "", nil
	}
	if c == nil {
		return "", ErrKeyMissing
	}
	plain, err := json.Marshal(credentials)
	if err != nil {
		return "", err
	}
	aead, err := c.sealer()
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := aead.Seal(nonce, nonce, plain, []byte(cipherVersion))
	return cipherVersion + base64.RawURLEncoding.EncodeToString(sealed), nil
}

// Open reverses Seal. An empty blob is valid and yields empty credentials.
func (c *Cipher) Open(blob string) (Credentials, error) {
	blob = strings.TrimSpace(blob)
	if blob == "" {
		return Credentials{}, nil
	}
	if c == nil {
		return nil, ErrKeyMissing
	}
	if !strings.HasPrefix(blob, cipherVersion) {
		return nil, ErrCiphertextInvalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(blob, cipherVersion))
	if err != nil {
		return nil, ErrCiphertextInvalid
	}
	aead, err := c.sealer()
	if err != nil {
		return nil, err
	}
	nonceSize := aead.NonceSize()
	if len(raw) < nonceSize+aead.Overhead() {
		return nil, ErrCiphertextInvalid
	}
	plain, err := aead.Open(nil, raw[:nonceSize], raw[nonceSize:], []byte(cipherVersion))
	if err != nil {
		return nil, ErrCiphertextInvalid
	}
	var credentials Credentials
	if err := json.Unmarshal(plain, &credentials); err != nil {
		return nil, ErrCiphertextInvalid
	}
	if credentials == nil {
		credentials = Credentials{}
	}
	return credentials, nil
}

func (c *Cipher) sealer() (cipher.AEAD, error) {
	block, err := aes.NewCipher(c.key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
