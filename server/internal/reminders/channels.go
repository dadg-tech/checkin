package reminders

import (
	"context"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	app "checkin/server/internal/app/reminders"
	"checkin/server/internal/domain"
	"checkin/server/internal/emailnotify"
	"checkin/server/internal/ntfy"
	"checkin/server/internal/store"
	"checkin/server/internal/webhooks"
	"checkin/server/internal/webpush"
)

var (
	ErrChannelNotReady  = errors.New("notification channel is unavailable or not configured")
	errChannelRejected  = errors.New("notification rejected")
	errChannelUncertain = errors.New("notification delivery could not be confirmed")
)

type ChannelOptions struct {
	PublicKey, PrivateKey, Subject string
	Secret                         []byte
	Email                          emailnotify.Sender
}

type ChannelMessage struct {
	Title   string `json:"title"`
	Body    string `json:"body"`
	LinkURL string `json:"url,omitempty"`
	Tag     string `json:"tag"`
	Silent  bool   `json:"silent"`
	ttl     time.Duration
}

type Channels struct {
	store           *store.GarageRepo
	push            *webpush.Sender
	ntfy            *ntfy.Sender
	email           emailnotify.Sender
	ntfyCipher      *webhooks.Cipher
	pushCipher      *webhooks.Cipher
	verificationKey []byte
}

// ChannelSecret selects the deployment secret before deriving per-purpose keys.
func ChannelSecret(getenv func(string) string) ([]byte, error) {
	for _, name := range []string{"NOTIFICATION_SECRET_KEY", "WEBHOOK_SECRET_KEY"} {
		value := strings.TrimSpace(getenv(name))
		if value == "" {
			continue
		}
		for _, encoding := range []*base64.Encoding{base64.StdEncoding.Strict(), base64.RawStdEncoding.Strict(), base64.RawURLEncoding.Strict()} {
			if key, err := encoding.DecodeString(value); err == nil && len(key) == 32 {
				return key, nil
			}
		}
		return nil, fmt.Errorf("%s must be a base64-encoded 32-byte key", name)
	}
	if key := strings.TrimSpace(getenv("LOCAL_LOGIN_KEY")); key != "" {
		return hex.DecodeString(key)
	}
	return []byte(strings.TrimSpace(getenv("TELEGRAM_BOT_TOKEN"))), nil
}

func NewChannels(ctx context.Context, garage *store.GarageRepo, opts ChannelOptions) (*Channels, error) {
	if (opts.PublicKey == "") != (opts.PrivateKey == "") {
		return nil, errors.New("configure both VAPID keys")
	}
	if opts.Subject == "" {
		opts.Subject = "mailto:notifications@localhost"
	}
	secret := opts.Secret
	if len(secret) == 0 {
		secret = make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return nil, err
		}
	}
	ntfyCipher, err := notificationCipher(secret, "ntfy-token")
	if err != nil {
		return nil, err
	}
	pushCipher, err := notificationCipher(secret, "webpush-keys")
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, secret, nil, "checkin/notifications/email-verify-hmac", 32)
	if err != nil {
		return nil, err
	}
	if opts.PublicKey == "" && len(opts.Secret) == 0 {
		opts.PublicKey, opts.PrivateKey, err = webpush.GenerateKeys()
		if err != nil {
			return nil, err
		}
	} else if opts.PublicKey == "" {
		keys, err := garage.LoadOrCreateNotificationKeys(ctx, func() (store.NotificationKeys, error) {
			public, private, err := webpush.GenerateKeys()
			if err != nil {
				return store.NotificationKeys{}, err
			}
			sealed, err := pushCipher.Seal(private)
			return store.NotificationKeys{PublicKey: public, PrivateKey: sealed, Subject: opts.Subject}, err
		})
		if err != nil {
			return nil, err
		}
		opts.PublicKey = keys.PublicKey
		opts.PrivateKey, err = pushCipher.Open(keys.PrivateKey)
		if err != nil {
			return nil, fmt.Errorf("open stored VAPID private key: %w", err)
		}
	}
	push, err := webpush.New(opts.PublicKey, opts.PrivateKey, opts.Subject, nil)
	if err != nil {
		return nil, err
	}
	return &Channels{store: garage, push: push, ntfy: ntfy.New(nil), email: opts.Email,
		ntfyCipher: ntfyCipher, pushCipher: pushCipher, verificationKey: key}, nil
}

func notificationCipher(secret []byte, purpose string) (*webhooks.Cipher, error) {
	key, err := hkdf.Key(sha256.New, secret, nil, "checkin/notifications/"+purpose, 32)
	if err != nil {
		return nil, err
	}
	return webhooks.NewCipher(key)
}

func (s *Service) EncryptWebPushAuth(auth string) (string, error) {
	if s.channels == nil || s.channels.push == nil {
		return "", ErrChannelNotReady
	}
	return s.channels.pushCipher.Seal(auth)
}

func (s *Service) SetChannels(channels *Channels) { s.channels = channels }

func (s *Service) ChannelState(ctx context.Context, id domain.UserID) (domain.NotificationChannelsState, error) {
	config, err := s.garage.NotificationConfig(ctx, id, s.clock())
	if err != nil {
		return domain.NotificationChannelsState{}, err
	}
	state := config.State
	user := domain.User{TelegramID: config.TelegramID}
	state.Telegram.Available = s.sender != nil && user.HasTelegramChat()
	state.WebPush.Subscriptions = []domain.WebPushDeviceView{}
	subs, err := s.garage.WebPushSubscriptions(ctx, id)
	if err != nil {
		return state, err
	}
	for _, sub := range subs {
		state.WebPush.Subscriptions = append(state.WebPush.Subscriptions, domain.WebPushDeviceView{
			EndpointHash: fmt.Sprintf("%x", sha256.Sum256([]byte(sub.Endpoint))),
			ID:           sub.ID, DeviceLabel: sub.DeviceLabel, CreatedAt: sub.CreatedAt, LastSuccessAt: sub.LastSuccessAt,
		})
	}
	if s.channels != nil {
		state.WebPush.Available = s.channels.push != nil
		if s.channels.push != nil {
			state.WebPush.VapidPublicKey = s.channels.push.PublicKey()
		}
		state.Ntfy.Available = s.channels.ntfy != nil
		state.Email.Available = s.channels.email != nil
	}
	return state, nil
}

func (s *Service) readyChannels(ctx context.Context, user domain.User) ([]domain.NotificationChannel, error) {
	config, err := s.garage.NotificationConfig(ctx, user.ID, s.clock())
	if err != nil {
		return nil, err
	}
	var channels []domain.NotificationChannel
	state := config.State
	if s.sender != nil && user.HasTelegramChat() && state.Telegram.Enabled {
		channels = append(channels, domain.ChannelTelegram)
	}
	if s.channels == nil {
		return channels, nil
	}
	if s.channels.push != nil && state.WebPush.Enabled {
		subs, err := s.garage.WebPushSubscriptions(ctx, user.ID)
		if err != nil {
			return nil, err
		}
		if len(subs) != 0 {
			channels = append(channels, domain.ChannelWebPush)
		}
	}
	if s.channels.ntfy != nil && state.Ntfy.Enabled && state.Ntfy.Topic != "" {
		channels = append(channels, domain.ChannelNtfy)
	}
	if s.channels.email != nil && state.Email.Enabled && state.Email.Verified && state.Email.Address != "" {
		channels = append(channels, domain.ChannelEmail)
	}
	return channels, nil
}

func (s *Service) EncryptNtfyToken(token string) (string, error) {
	if s.channels == nil || s.channels.ntfy == nil {
		return "", ErrChannelNotReady
	}
	return s.channels.ntfyCipher.Seal(token)
}

func (s *Service) TestChannel(ctx context.Context, id domain.UserID, channel domain.NotificationChannel) error {
	if s.channels == nil {
		return ErrChannelNotReady
	}
	message := ChannelMessage{Title: "Check-in", Body: "Проверка уведомлений Check-in.", Tag: "checkin-test"}
	if s.publicURL != nil {
		message.LinkURL = s.publicURL.String()
	}
	return s.channels.send(ctx, id, channel, message, true, s.clock())
}

func (s *Service) RequestNotificationEmail(ctx context.Context, id domain.UserID, address string) error {
	if s.channels == nil || s.channels.email == nil {
		return ErrChannelNotReady
	}
	value, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return err
	}
	code := fmt.Sprintf("%06d", value.Int64())
	hash := s.channels.hashCode(id, code)
	if err := s.garage.RequestNotificationEmail(ctx, id, address, hash, s.clock()); err != nil {
		return err
	}
	cfg, err := s.channels.store.NotificationConfig(ctx, id, s.clock())
	if err != nil {
		return err
	}
	if err := s.channels.email.Send(ctx, cfg.State.Email.Address, "Код подтверждения Check-in", "Ваш код: "+code+"\nСрок действия кода — 15 минут."); err != nil {
		return errChannelRejected
	}
	return nil
}

func (s *Service) ConfirmNotificationEmail(ctx context.Context, id domain.UserID, code string) error {
	if s.channels == nil || s.channels.email == nil {
		return ErrChannelNotReady
	}
	return s.garage.ConfirmNotificationEmail(ctx, id, s.channels.hashCode(id, code), s.clock())
}

func (c *Channels) hashCode(id domain.UserID, code string) string {
	keyed := hmac.New(sha256.New, c.verificationKey)
	_, _ = fmt.Fprintf(keyed, "notify-email:%d:%s", id, code)
	return hex.EncodeToString(keyed.Sum(nil))
}

func (c *Channels) send(ctx context.Context, id domain.UserID, channel domain.NotificationChannel, msg ChannelMessage, test bool, now time.Time) error {
	cfg, err := c.store.NotificationConfig(ctx, id, now)
	if err != nil {
		return errChannelRejected
	}
	state := cfg.State
	switch channel {
	case domain.ChannelWebPush:
		if c.push == nil || !(test || state.WebPush.Enabled) {
			return ErrChannelNotReady
		}
		return c.sendPush(ctx, id, msg, now)
	case domain.ChannelNtfy:
		if c.ntfy == nil || state.Ntfy.Topic == "" || !(test || state.Ntfy.Enabled) {
			return ErrChannelNotReady
		}
		var token string
		if state.Ntfy.HasToken {
			token, err = c.ntfyCipher.Open(cfg.NtfyTokenEnc)
			if err != nil {
				return errChannelRejected
			}
		}
		err = c.ntfy.Send(ctx, state.Ntfy.ServerURL, state.Ntfy.Topic, token, msg.Title, msg.Body, msg.LinkURL, msg.Silent)
		if errors.Is(err, ntfy.ErrInvalid) || errors.Is(err, ntfy.ErrRejected) {
			return errChannelRejected
		}
	case domain.ChannelEmail:
		if c.email == nil || !state.Email.Verified || !(test || state.Email.Enabled) {
			return ErrChannelNotReady
		}
		body := msg.Body
		if msg.LinkURL != "" {
			body += "\n\n" + msg.LinkURL
		}
		err = c.email.Send(ctx, state.Email.Address, msg.Title, body)
		if errors.Is(err, emailnotify.ErrInvalid) || errors.Is(err, emailnotify.ErrRejected) {
			return errChannelRejected
		}
	default:
		return ErrChannelNotReady
	}
	if err != nil {
		return errChannelUncertain
	}
	return nil
}

func (c *Channels) sendPush(ctx context.Context, id domain.UserID, msg ChannelMessage, now time.Time) error {
	subs, err := c.store.WebPushSubscriptions(ctx, id)
	if err != nil {
		return errChannelRejected
	}
	if len(subs) == 0 {
		return ErrChannelNotReady
	}
	payload, err := pushPayload(msg)
	if err != nil {
		return errChannelRejected
	}
	// Send to all devices within the shared batch deadline.
	type outcome struct {
		sent      bool
		uncertain bool
		storage   error
	}
	results := make(chan outcome, len(subs))
	for _, sub := range subs {
		go func() {
			delivery := sub
			auth, err := c.pushCipher.Open(sub.Auth)
			if err != nil {
				results <- outcome{uncertain: true}
				return
			}
			delivery.Auth = auth
			var sendErr error
			if msg.ttl > 0 {
				sendErr = c.push.SendWithTTL(ctx, delivery, payload, msg.Silent, msg.ttl)
			} else {
				sendErr = c.push.Send(ctx, delivery, payload, msg.Silent)
			}
			saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			defer cancel()
			saveErr := c.store.RecordWebPushResult(saveCtx, sub, now.UTC().Format(time.RFC3339Nano),
				sendErr == nil, errors.Is(sendErr, webpush.ErrGone))
			results <- outcome{sent: sendErr == nil, uncertain: errors.Is(sendErr, webpush.ErrUncertain), storage: saveErr}
		}()
	}
	var sent, uncertain bool
	for range subs {
		result := <-results
		sent = sent || result.sent
		uncertain = uncertain || result.uncertain || result.storage != nil
	}
	if sent {
		return nil
	}
	if uncertain {
		return errChannelUncertain
	}
	return errChannelRejected
}

func pushPayload(msg ChannelMessage) ([]byte, error) {
	for {
		payload, err := json.Marshal(msg)
		if err != nil {
			return nil, err
		}
		if len(payload) <= webpush.MaxPayload {
			return payload, nil
		}
		if len(msg.Body) == 0 {
			return nil, webpush.ErrInvalid
		}
		end := max(0, len(msg.Body)-len(payload)+webpush.MaxPayload)
		for end > 0 && end < len(msg.Body) && !utf8.RuneStart(msg.Body[end]) {
			end--
		}
		msg.Body = strings.TrimSpace(msg.Body[:end])
	}
}

func (s *deliverySender) channelMessage(m app.Message) ChannelMessage {
	msg := s.render(m)
	link := msg.LinkURL
	if link == "" && s.publicURL != nil {
		link = s.publicURL.String()
	}
	tag := sha256.Sum256([]byte(m.Intents[0].Key()))
	return ChannelMessage{
		Title: "Check-in", Body: plainText(msg.Text), LinkURL: link, Silent: msg.Silent,
		Tag: "checkin-" + strconv.FormatInt(m.Car.ID, 10) + "-" + hex.EncodeToString(tag[:8]),
	}
}

func (s *Service) telegramEnabled(ctx context.Context, id domain.UserID) (bool, error) {
	if s.sender == nil {
		return false, nil
	}
	cfg, err := s.garage.NotificationConfig(ctx, id, s.clock())
	user := domain.User{TelegramID: cfg.TelegramID}
	return err == nil && user.HasTelegramChat() && cfg.State.Telegram.Enabled, err
}

func IsChannelDeliveryError(err error) bool {
	return errors.Is(err, errChannelRejected) || errors.Is(err, errChannelUncertain)
}
