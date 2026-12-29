package webpush

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
	"golang.org/x/crypto/hkdf"
)

const MaxPayload = 3993

var (
	ErrInvalid   = errors.New("invalid web push configuration or payload")
	ErrGone      = errors.New("web push subscription expired")
	ErrRejected  = errors.New("web push service rejected the notification")
	ErrUncertain = errors.New("web push delivery could not be confirmed")
)

var encoding = base64.RawURLEncoding.Strict()

type Sender struct {
	client    *http.Client
	key       *ecdsa.PrivateKey
	publicKey string
	subject   string
}

func GenerateKeys() (public, private string, err error) {
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", err
	}
	return encoding.EncodeToString(key.PublicKey().Bytes()), encoding.EncodeToString(key.Bytes()), nil
}

func decode(value string) ([]byte, error) {
	return encoding.DecodeString(strings.TrimRight(value, "="))
}

func New(public, private, subject string, client *http.Client) (*Sender, error) {
	raw, err := decode(private)
	if err != nil {
		return nil, ErrInvalid
	}
	key, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), raw)
	if err != nil {
		return nil, ErrInvalid
	}
	expectedPublic, err := key.PublicKey.Bytes()
	if err != nil {
		return nil, ErrInvalid
	}
	rawPublic, err := decode(public)
	if err != nil || !bytes.Equal(rawPublic, expectedPublic) {
		return nil, ErrInvalid
	}
	u, err := url.Parse(subject)
	if err != nil || !(u.Scheme == "mailto" && u.Opaque != "" || u.Scheme == "https" && u.Hostname() != "") {
		return nil, ErrInvalid
	}
	if client == nil {
		client = outbound.NewSafeClient(nil)
	}
	return &Sender{client: client, key: key, publicKey: encoding.EncodeToString(rawPublic), subject: subject}, nil
}

func (s *Sender) PublicKey() string { return s.publicKey }

func subscriptionKeys(sub domain.WebPushSubscription) (*ecdh.PublicKey, []byte, error) {
	rawKey, keyErr := decode(sub.P256DH)
	auth, authErr := decode(sub.Auth)
	if keyErr != nil || authErr != nil || len(rawKey) != 65 || len(auth) != 16 {
		return nil, nil, ErrInvalid
	}
	key, err := ecdh.P256().NewPublicKey(rawKey)
	if err != nil {
		return nil, nil, ErrInvalid
	}
	return key, auth, nil
}

func ValidateSubscription(sub domain.WebPushSubscription) error {
	if _, err := outbound.ValidatePublicHTTPSURL(sub.Endpoint); err != nil {
		return ErrInvalid
	}
	_, _, err := subscriptionKeys(sub)
	return err
}

func (s *Sender) authorization(endpoint *url.URL, now time.Time) (string, error) {
	header := encoding.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`))
	origin := *endpoint
	origin.Path, origin.RawPath, origin.RawQuery, origin.ForceQuery = "", "", "", false
	if origin.Port() == "443" {
		origin.Host = origin.Hostname()
		if strings.Contains(origin.Host, ":") {
			origin.Host = "[" + origin.Host + "]"
		}
	}
	origin.Host = strings.ToLower(origin.Host)
	claims, err := json.Marshal(struct {
		Audience string `json:"aud"`
		Expires  int64  `json:"exp"`
		Subject  string `json:"sub"`
	}{origin.String(), now.Add(12 * time.Hour).Unix(), s.subject})
	if err != nil {
		return "", err
	}
	token := header + "." + encoding.EncodeToString(claims)
	digest := sha256.Sum256([]byte(token))
	r, sigS, err := ecdsa.Sign(rand.Reader, s.key, digest[:])
	if err != nil {
		return "", err
	}
	var signature [64]byte
	r.FillBytes(signature[:32])
	sigS.FillBytes(signature[32:])
	return "vapid t=" + token + "." + encoding.EncodeToString(signature[:]) + ", k=" + s.publicKey, nil
}

func expand(prk []byte, info []byte, length int) ([]byte, error) {
	out := make([]byte, length)
	_, err := io.ReadFull(hkdf.Expand(sha256.New, prk, info), out)
	return out, err
}

// encrypt produces one final aes128gcm record as specified by RFC 8291.
func encrypt(sub domain.WebPushSubscription, payload []byte) ([]byte, error) {
	if len(payload) > MaxPayload {
		return nil, ErrInvalid
	}
	receiver, auth, err := subscriptionKeys(sub)
	if err != nil {
		return nil, err
	}
	ephemeral, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	shared, err := ephemeral.ECDH(receiver)
	if err != nil {
		return nil, err
	}
	public := ephemeral.PublicKey().Bytes()
	info := append([]byte("WebPush: info\x00"), receiver.Bytes()...)
	info = append(info, public...)
	ikm, err := expand(hkdf.Extract(sha256.New, shared, auth), info, 32)
	if err != nil {
		return nil, err
	}
	var salt [16]byte
	if _, err := rand.Read(salt[:]); err != nil {
		return nil, err
	}
	prk := hkdf.Extract(sha256.New, ikm, salt[:])
	cek, err := expand(prk, []byte("Content-Encoding: aes128gcm\x00"), 16)
	if err != nil {
		return nil, err
	}
	nonce, err := expand(prk, []byte("Content-Encoding: nonce\x00"), 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	body := binary.BigEndian.AppendUint32(salt[:], 4096)
	body = append(append(body, byte(len(public))), public...)
	plain := append(append([]byte(nil), payload...), 2)
	return gcm.Seal(body, nonce, plain, nil), nil
}

func (s *Sender) Send(ctx context.Context, sub domain.WebPushSubscription, payload []byte, silent bool) error {
	return s.SendWithTTL(ctx, sub, payload, silent, 24*time.Hour)
}

func (s *Sender) SendWithTTL(ctx context.Context, sub domain.WebPushSubscription, payload []byte, silent bool, ttl time.Duration) error {
	endpoint, err := outbound.ValidatePublicHTTPSURL(sub.Endpoint)
	if err != nil {
		return ErrInvalid
	}
	body, err := encrypt(sub, payload)
	if err != nil {
		return ErrInvalid
	}
	authorization, err := s.authorization(endpoint, time.Now())
	if err != nil {
		return ErrInvalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return ErrInvalid
	}
	req.Header.Set("Authorization", authorization)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", strconv.FormatInt(max(0, int64(ttl/time.Second)), 10))
	if silent {
		req.Header.Set("Urgency", "low")
	}
	response, err := s.client.Do(req)
	if err != nil {
		if errors.Is(err, outbound.ErrBlockedAddress) || errors.Is(err, outbound.ErrUnsafeRedirect) {
			return ErrRejected
		}
		return ErrUncertain
	}
	defer response.Body.Close()
	switch status := response.StatusCode; {
	case status >= 200 && status < 300:
		return nil
	case status == http.StatusNotFound || status == http.StatusGone:
		return ErrGone
	case status >= 400 && status < 500:
		return fmt.Errorf("%w (HTTP %d)", ErrRejected, status)
	default:
		return fmt.Errorf("%w (HTTP %d)", ErrUncertain, status)
	}
}
