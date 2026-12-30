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
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/hkdf"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

type responseTransport func(*http.Request) (*http.Response, error)

func (f responseTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func deriveKey(t *testing.T, secret, salt, info []byte, n int) []byte {
	t.Helper()
	key := make([]byte, n)
	if _, err := io.ReadFull(hkdf.New(sha256.New, secret, salt, info), key); err != nil {
		t.Fatal(err)
	}
	return key
}

func TestSendEncryptsPayloadAndSignsVAPID(t *testing.T) {
	public, private, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	receiver, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := bytes.Repeat([]byte{42}, 16)
	sub := domain.WebPushSubscription{
		Endpoint: "https://push.example/subscription?value=test",
		P256DH:   encoding.EncodeToString(receiver.PublicKey().Bytes()),
		Auth:     encoding.EncodeToString(auth),
	}

	var captured *http.Request
	var capturedBody []byte
	client := &http.Client{Transport: responseTransport(func(r *http.Request) (*http.Response, error) {
		captured = r
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		capturedBody = body
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	})}
	sender, err := New(public, private, "mailto:notifications@example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	message := []byte(`{"title":"Check-in","body":"Проверка"}`)
	if err := sender.SendWithTTL(t.Context(), sub, message, true, time.Hour); err != nil {
		t.Fatal(err)
	}
	if captured == nil {
		t.Fatal("no request captured")
	}
	if captured.Method != http.MethodPost || captured.Header.Get("Content-Encoding") != "aes128gcm" ||
		captured.Header.Get("Content-Type") != "application/octet-stream" {
		t.Fatalf("invalid request metadata: method=%s encoding=%s content-type=%s",
			captured.Method, captured.Header.Get("Content-Encoding"), captured.Header.Get("Content-Type"))
	}
	if got := captured.Header.Get("TTL"); got != "3600" {
		t.Fatalf("TTL header = %q, want 3600", got)
	}
	if got := captured.Header.Get("Urgency"); got != "low" {
		t.Fatalf("Urgency header = %q, want low", got)
	}

	token, encodedKey, ok := strings.Cut(strings.TrimPrefix(captured.Header.Get("Authorization"), "vapid t="), ", k=")
	if !ok || encodedKey != public {
		t.Fatal("missing VAPID identity")
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatal("malformed VAPID token")
	}
	headerBytes, err := encoding.DecodeString(parts[0])
	if err != nil {
		t.Fatal(err)
	}
	var jwtHeader struct {
		Alg string `json:"alg"`
		Typ string `json:"typ"`
	}
	if err := json.Unmarshal(headerBytes, &jwtHeader); err != nil || jwtHeader.Alg != "ES256" {
		t.Fatalf("invalid VAPID header: %s (%v)", headerBytes, err)
	}
	payload, err := encoding.DecodeString(parts[1])
	var claims struct {
		Aud string `json:"aud"`
		Sub string `json:"sub"`
		Exp int64  `json:"exp"`
	}
	if err != nil || json.Unmarshal(payload, &claims) != nil || claims.Aud != "https://push.example" ||
		claims.Sub != "mailto:notifications@example.com" ||
		claims.Exp <= time.Now().Unix() || time.Until(time.Unix(claims.Exp, 0)) > 24*time.Hour {
		t.Fatalf("invalid VAPID claims: %+v (%v)", claims, err)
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

	record := capturedBody
	if size, publicLen := binary.BigEndian.Uint32(record[16:20]), record[20]; size != 4096 || publicLen != 65 {
		t.Fatalf("record size=%d, public key length=%d", size, publicLen)
	}
	ephemeral, err := ecdh.P256().NewPublicKey(record[21:86])
	if err != nil {
		t.Fatal(err)
	}
	shared, err := receiver.ECDH(ephemeral)
	if err != nil {
		t.Fatal(err)
	}
	info := append([]byte("WebPush: info\x00"), receiver.PublicKey().Bytes()...)
	ikm := deriveKey(t, shared, auth, append(info, ephemeral.Bytes()...), 32)
	cek := deriveKey(t, ikm, record[:16], []byte("Content-Encoding: aes128gcm\x00"), 16)
	nonce := deriveKey(t, ikm, record[:16], []byte("Content-Encoding: nonce\x00"), 12)
	block, err := aes.NewCipher(cek)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := gcm.Open(nil, nonce, record[86:], nil)
	if err != nil {
		t.Fatalf("failed to decrypt record: %v", err)
	}
	prefix := append(append([]byte(nil), message...), 2)
	if len(plain) < len(prefix) || !bytes.Equal(plain[:len(prefix)], prefix) {
		t.Fatalf("bad decrypted plaintext: %q", plain)
	}
	for _, b := range plain[len(prefix):] {
		if b != 0 {
			t.Fatalf("unexpected non-zero padding in record")
		}
	}
}

func TestSendConcurrentPayloadDoesNotMutateSharedSlice(t *testing.T) {
	public, private, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	receiver, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := bytes.Repeat([]byte{45}, 16)
	sub := domain.WebPushSubscription{
		Endpoint: "https://push.example/subscription?value=test",
		P256DH:   encoding.EncodeToString(receiver.PublicKey().Bytes()),
		Auth:     encoding.EncodeToString(auth),
	}
	client := &http.Client{Transport: responseTransport(func(r *http.Request) (*http.Response, error) {
		_, _ = io.Copy(io.Discard, r.Body)
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	})}
	sender, err := New(public, private, "mailto:notifications@example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	message := []byte(`{"title":"Check-in","body":"Проверка"}`)
	payload := make([]byte, len(message), len(message)+64)
	copy(payload, message)
	want := bytes.Clone(payload)

	const workers = 8
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- sender.SendWithTTL(t.Context(), sub, payload, false, time.Hour)
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent send failed: %v", err)
		}
	}
	if !bytes.Equal(payload, want) {
		t.Fatalf("shared payload backing array was mutated: got %q, want %q", payload, want)
	}
}

func TestSendNormalizesVAPIDAudienceOrigin(t *testing.T) {
	public, private, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	receiver, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := bytes.Repeat([]byte{7}, 16)
	sub := domain.WebPushSubscription{
		Endpoint: "https://Push.Example:443/subscription?value=test",
		P256DH:   encoding.EncodeToString(receiver.PublicKey().Bytes()),
		Auth:     encoding.EncodeToString(auth),
	}
	var authorization string
	client := &http.Client{Transport: responseTransport(func(r *http.Request) (*http.Response, error) {
		authorization = r.Header.Get("Authorization")
		_, _ = io.Copy(io.Discard, r.Body)
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	})}
	sender, err := New(public, private, "mailto:notifications@example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	if err := sender.SendWithTTL(t.Context(), sub, []byte(`{"title":"Check-in"}`), false, time.Hour); err != nil {
		t.Fatal(err)
	}
	token, _, ok := strings.Cut(strings.TrimPrefix(authorization, "vapid t="), ", k=")
	if !ok {
		t.Fatal("missing VAPID identity")
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("malformed VAPID token: %q", token)
	}
	payload, err := encoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims struct {
		Aud string `json:"aud"`
	}
	if err := json.Unmarshal(payload, &claims); err != nil {
		t.Fatal(err)
	}
	if claims.Aud != "https://push.example" {
		t.Fatalf("aud = %q, want https://push.example", claims.Aud)
	}
}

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
		if r.Header.Get("Urgency") != "" {
			t.Fatalf("unexpected Urgency header for non-silent push: %q", r.Header.Get("Urgency"))
		}
		if !strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") {
			t.Fatal("missing VAPID authorization")
		}
		return &http.Response{StatusCode: status, Body: http.NoBody}, nil
	})}
	sender, err := New(public, private, "mailto:notifications@example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	sub := domain.WebPushSubscription{Endpoint: "https://push.example/subscription?value=test",
		P256DH: decoder, Auth: encoding.EncodeToString(make([]byte, 16))}
	for _, tc := range []struct {
		status int
		want   error
	}{
		{http.StatusCreated, nil}, {http.StatusGone, ErrGone}, {http.StatusNotFound, ErrGone},
		{http.StatusTooManyRequests, ErrRejected}, {http.StatusBadGateway, ErrUncertain},
	} {
		status = tc.status
		if err := sender.Send(t.Context(), sub, []byte("test"), false); !errors.Is(err, tc.want) {
			t.Fatalf("status %d: got %v, want %v", status, err, tc.want)
		}
	}
	sub.Endpoint = "https://127.0.0.1/subscription"
	if err := sender.Send(t.Context(), sub, []byte("test"), false); !errors.Is(err, ErrInvalid) || calls != 5 {
		t.Fatalf("unsafe endpoint reached transport: err=%v, calls=%d", err, calls)
	}
}

func TestSendMapsTransportSSRFErrors(t *testing.T) {
	public, private, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	decoder, _, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	sub := domain.WebPushSubscription{Endpoint: "https://push.example/subscription",
		P256DH: decoder, Auth: encoding.EncodeToString(make([]byte, 16))}

	for _, tc := range []struct {
		err  error
		want error
	}{
		{outbound.ErrBlockedAddress, ErrRejected},
		{outbound.ErrUnsafeRedirect, ErrRejected},
		{errors.New("network down"), ErrUncertain},
	} {
		client := &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
			return nil, tc.err
		})}
		sender, err := New(public, private, "mailto:notifications@example.com", client)
		if err != nil {
			t.Fatal(err)
		}
		if err := sender.Send(t.Context(), sub, []byte("test"), false); !errors.Is(err, tc.want) {
			t.Fatalf("transport error %v: got %v, want %v", tc.err, err, tc.want)
		}
	}
}

func TestSendRejectsInvalidInput(t *testing.T) {
	public, private, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	decoder, _, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	client := &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	})}
	sender, err := New(public, private, "mailto:notifications@example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	valid := domain.WebPushSubscription{Endpoint: "https://push.example/subscription",
		P256DH: decoder, Auth: encoding.EncodeToString(make([]byte, 16))}

	if err := sender.Send(t.Context(), valid, bytes.Repeat([]byte{1}, MaxPayload+1), false); !errors.Is(err, ErrInvalid) {
		t.Fatalf("oversized payload: got %v, want ErrInvalid", err)
	}
	badKeys := valid
	badKeys.P256DH = "not-a-key"
	if err := sender.Send(t.Context(), badKeys, []byte("test"), false); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid subscription keys: got %v, want ErrInvalid", err)
	}
	if calls != 0 {
		t.Fatalf("invalid inputs reached transport: calls=%d", calls)
	}

	otherPublic, _, err := GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := New(otherPublic, private, "mailto:notifications@example.com", client); !errors.Is(err, ErrInvalid) {
		t.Fatalf("mismatched keypair: got %v, want ErrInvalid", err)
	}
	if _, err := New(public, private, "ftp://example.com", client); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid subject: got %v, want ErrInvalid", err)
	}
	httpsSender, err := New(public, private, "https://example.com", client)
	if err != nil {
		t.Fatal(err)
	}
	if got := vapidSubscriber(httpsSender.subject); got != "https://example.com" {
		t.Fatalf("https subject transformed to %q", got)
	}
}
