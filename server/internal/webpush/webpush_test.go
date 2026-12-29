package webpush

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"golang.org/x/crypto/hkdf"
)

func TestEncryptionRoundTrip(t *testing.T) {
	receiver, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := bytes.Repeat([]byte{42}, 16)
	sub := domain.WebPushSubscription{P256DH: encoding.EncodeToString(receiver.PublicKey().Bytes()), Auth: encoding.EncodeToString(auth)}
	message := []byte(`{"title":"Check-in","body":"Проверка"}`)
	record, err := encrypt(sub, message)
	if err != nil {
		t.Fatal(err)
	}
	if size, publicLen := binary.BigEndian.Uint32(record[16:20]), record[20]; size != 4096 || publicLen != 65 {
		t.Fatalf("record size=%d, public key length=%d", size, publicLen)
	}
	key, err := ecdh.P256().NewPublicKey(record[21:86])
	if err != nil {
		t.Fatal(err)
	}
	shared, err := receiver.ECDH(key)
	if err != nil {
		t.Fatal(err)
	}
	derive := func(secret, salt, info []byte, n int) []byte {
		t.Helper()
		key := make([]byte, n)
		if _, err := io.ReadFull(hkdf.New(sha256.New, secret, salt, info), key); err != nil {
			t.Fatal(err)
		}
		return key
	}
	info := append([]byte("WebPush: info\x00"), receiver.PublicKey().Bytes()...)
	ikm := derive(shared, auth, append(info, key.Bytes()...), 32)
	cek := derive(ikm, record[:16], []byte("Content-Encoding: aes128gcm\x00"), 16)
	nonce := derive(ikm, record[:16], []byte("Content-Encoding: nonce\x00"), 12)
	block, err := aes.NewCipher(cek)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := gcm.Open(nil, nonce, record[86:], nil)
	if err != nil || !bytes.Equal(plain, append(message, 2)) {
		t.Fatalf("bad decrypted record: %q, %v", plain, err)
	}
}

type responseTransport func(*http.Request) (*http.Response, error)

func (f responseTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestSendVAPIDAndProviderStatus(t *testing.T) {
	public, private, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	decoder, _, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	status := http.StatusCreated
	calls := 0
	client := &http.Client{Transport: responseTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != http.MethodPost || r.Header.Get("Content-Encoding") != "aes128gcm" || r.Header.Get("TTL") != "86400" {
			t.Fatalf("invalid request metadata: %v", r.Method)
		}
		token, encodedKey, ok := strings.Cut(strings.TrimPrefix(r.Header.Get("Authorization"), "vapid t="), ", k=")
		if !ok || encodedKey != public {
			t.Fatal("missing VAPID identity")
		}
		parts := strings.Split(token, ".")
		if len(parts) != 3 {
			t.Fatal("malformed VAPID token")
		}
		payload, err := encoding.DecodeString(parts[1])
		var claims struct {
			Aud string `json:"aud"`
			Sub string `json:"sub"`
			Exp int64  `json:"exp"`
		}
		if err != nil || json.Unmarshal(payload, &claims) != nil || claims.Aud != "https://push.example" ||
			claims.Sub != "mailto:notifications@example.com" || time.Until(time.Unix(claims.Exp, 0)) > 24*time.Hour || claims.Exp <= time.Now().Unix() {
			t.Fatal("invalid VAPID claims")
		}
		rawKey, err := encoding.DecodeString(encodedKey)
		if err != nil {
			t.Fatal(err)
		}
		key, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), rawKey)
		if err != nil {
			t.Fatal(err)
		}
		sig, err := encoding.DecodeString(parts[2])
		if err != nil || len(sig) != 64 {
			t.Fatal("invalid VAPID signature format")
		}
		digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
		if !ecdsa.Verify(key, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
			t.Fatal("invalid VAPID signature")
		}
		return &http.Response{StatusCode: status, Body: http.NoBody}, nil
	})}
	sender, err := New(public, private, "mailto:notifications@example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	sub := domain.WebPushSubscription{Endpoint: "https://push.example:443/subscription?value=test",
		P256DH: decoder, Auth: encoding.EncodeToString(make([]byte, 16))}
	for _, tc := range []struct {
		status int
		want   error
	}{
		{http.StatusCreated, nil}, {http.StatusGone, ErrGone}, {http.StatusNotFound, ErrGone},
		{http.StatusTooManyRequests, ErrRejected}, {http.StatusBadGateway, ErrUncertain},
	} {
		status = tc.status
		if err := sender.Send(t.Context(), sub, []byte("test"), true); !errors.Is(err, tc.want) {
			t.Fatalf("status %d: got %v, want %v", status, err, tc.want)
		}
	}
	sub.Endpoint = "https://127.0.0.1/subscription"
	if err := sender.Send(t.Context(), sub, []byte("test"), false); !errors.Is(err, ErrInvalid) || calls != 5 {
		t.Fatalf("unsafe endpoint reached transport: err=%v, calls=%d", err, calls)
	}
}
