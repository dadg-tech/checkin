package telemetry

import (
	"encoding/json"
	"strings"

	"checkin/server/internal/secretbox"
)

// Cipher encrypts connector credentials at rest.
type Cipher struct {
	box *secretbox.Cipher
}

// ParseKey reads one base64-encoded 32-byte key. An empty value disables
// credential storage and returns a nil cipher without an error.
func ParseKey(spec string) (*Cipher, error) {
	box, err := secretbox.ParseKey(spec)
	if err != nil {
		return nil, credentialCipherError(err)
	}
	if box == nil {
		return nil, nil
	}
	return &Cipher{box: box}, nil
}

func NewCipher(key []byte) (*Cipher, error) {
	box, err := secretbox.NewCipher(key)
	if err != nil {
		return nil, credentialCipherError(err)
	}
	return &Cipher{box: box}, nil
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
	blob, err := c.box.Seal(plain)
	return blob, credentialCipherError(err)
}

// Open reverses Seal. An empty blob is valid and yields empty credentials.
func (c *Cipher) Open(blob string) (Credentials, error) {
	if strings.TrimSpace(blob) == "" {
		return Credentials{}, nil
	}
	if c == nil {
		return nil, ErrKeyMissing
	}
	plain, err := c.box.Open(blob)
	if err != nil {
		return nil, credentialCipherError(err)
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

func credentialCipherError(err error) error {
	switch err {
	case secretbox.ErrInvalidKey:
		return ErrInvalidKey
	case secretbox.ErrKeyMissing:
		return ErrKeyMissing
	case secretbox.ErrCiphertextInvalid:
		return ErrCiphertextInvalid
	default:
		return err
	}
}
