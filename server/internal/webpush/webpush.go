package webpush

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	webpushlib "github.com/SherClockHolmes/webpush-go"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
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
	client     *http.Client
	publicKey  string
	privateKey string
	subject    string
}

func GenerateKeys() (public, private string, err error) {
	private, public, err = webpushlib.GenerateVAPIDKeys()
	if err != nil {
		return "", "", err
	}
	return public, private, nil
}

func decode(value string) ([]byte, error) {
	return encoding.DecodeString(strings.TrimRight(value, "="))
}

func New(public, private, subject string, client *http.Client) (*Sender, error) {
	rawPrivate, err := decode(private)
	if err != nil {
		return nil, ErrInvalid
	}
	key, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), rawPrivate)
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
	return &Sender{
		client:     client,
		publicKey:  encoding.EncodeToString(rawPublic),
		privateKey: encoding.EncodeToString(rawPrivate),
		subject:    subject,
	}, nil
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

// vapidSubscriber adapts a mailto: or https: subject for webpush-go, which
// prepends "mailto:" to any Subscriber value that is not an https: URL.
func vapidSubscriber(subject string) string {
	if strings.HasPrefix(subject, "https:") {
		return subject
	}
	return strings.TrimPrefix(subject, "mailto:")
}

func normalizedEndpoint(endpoint *url.URL) *url.URL {
	normalized := *endpoint
	if normalized.Port() == "443" {
		normalized.Host = normalized.Hostname()
		if strings.Contains(normalized.Host, ":") {
			normalized.Host = "[" + normalized.Host + "]"
		}
	}
	normalized.Host = strings.ToLower(normalized.Host)
	return &normalized
}

func (s *Sender) Send(ctx context.Context, sub domain.WebPushSubscription, payload []byte, silent bool) error {
	return s.SendWithTTL(ctx, sub, payload, silent, 24*time.Hour)
}

func (s *Sender) SendWithTTL(ctx context.Context, sub domain.WebPushSubscription, payload []byte, silent bool, ttl time.Duration) error {
	if len(payload) > MaxPayload {
		return ErrInvalid
	}
	endpoint, err := outbound.ValidatePublicHTTPSURL(sub.Endpoint)
	if err != nil {
		return ErrInvalid
	}
	if _, _, err := subscriptionKeys(sub); err != nil {
		return ErrInvalid
	}

	wpSub := &webpushlib.Subscription{
		Endpoint: normalizedEndpoint(endpoint).String(),
		Keys: webpushlib.Keys{
			P256dh: sub.P256DH,
			Auth:   sub.Auth,
		},
	}
	opts := &webpushlib.Options{
		HTTPClient:      s.client,
		Subscriber:      vapidSubscriber(s.subject),
		TTL:             int(max(0, int64(ttl/time.Second))),
		VAPIDPublicKey:  s.publicKey,
		VAPIDPrivateKey: s.privateKey,
	}
	if silent {
		opts.Urgency = webpushlib.UrgencyLow
	}

	response, err := webpushlib.SendNotificationWithContext(ctx, bytes.Clone(payload), wpSub, opts)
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
