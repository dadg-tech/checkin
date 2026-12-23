package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"testing"

	jose "github.com/go-jose/go-jose/v4"
)

func TestValidateDADGPrivateKey(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jwkJSON, err := json.Marshal(jose.JSONWebKey{
		Key: priv, KeyID: "test", Algorithm: "EdDSA", Use: "sig",
	})
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})

	for name, raw := range map[string]string{
		"empty": "",
		"jwk":   string(jwkJSON),
		"pem":   string(pemBytes),
	} {
		if err := ValidateDADGPrivateKey(raw); err != nil {
			t.Errorf("%s: unexpected error: %v", name, err)
		}
	}
	for name, raw := range map[string]string{
		"garbage":   "not-a-key",
		"rsa jwk":   `{"kty":"RSA","n":"AQAB","e":"AQAB"}`,
		"empty jwk": "{}",
	} {
		if err := ValidateDADGPrivateKey(raw); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
}
