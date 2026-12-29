package domain

// LocalAccountID is exact in JavaScript and outside Telegram's ID range.
const LocalAccountID int64 = 1<<53 - 1

func (u User) HasTelegramChat() bool {
	return u.TelegramID > 0 && u.TelegramID != LocalAccountID
}

type NotificationChannel string

const (
	ChannelTelegram NotificationChannel = "telegram"
	ChannelWebPush  NotificationChannel = "web_push"
	ChannelNtfy     NotificationChannel = "ntfy"
	ChannelEmail    NotificationChannel = "email"
)

type WebPushSubscription struct {
	ID            int64
	UserID        UserID
	Endpoint      string `json:"-"`
	P256DH        string `json:"-"`
	Auth          string `json:"-"`
	DeviceLabel   string
	CreatedAt     string
	LastSuccessAt *string
	LastErrorAt   *string
	FailureCount  int
}

type WebPushDeviceView struct {
	EndpointHash  string  `json:"endpointHash"`
	ID            int64   `json:"id"`
	DeviceLabel   string  `json:"deviceLabel"`
	CreatedAt     string  `json:"createdAt"`
	LastSuccessAt *string `json:"lastSuccessAt"`
}

type ChannelState struct {
	Available bool `json:"available"`
	Enabled   bool `json:"enabled"`
}

type WebPushChannelState struct {
	ChannelState
	VapidPublicKey string              `json:"vapidPublicKey"`
	Subscriptions  []WebPushDeviceView `json:"subscriptions"`
}

type NtfyChannelState struct {
	ChannelState
	ServerURL string `json:"serverUrl"`
	Topic     string `json:"topic"`
	HasToken  bool   `json:"hasToken"`
}

type EmailChannelState struct {
	ChannelState
	Address             string `json:"address"`
	Verified            bool   `json:"verified"`
	PendingVerification bool   `json:"pendingVerification"`
}

type NotificationChannelsState struct {
	Telegram ChannelState        `json:"telegram"`
	WebPush  WebPushChannelState `json:"webPush"`
	Ntfy     NtfyChannelState    `json:"ntfy"`
	Email    EmailChannelState   `json:"email"`
}

type NotificationChannelsPatch struct {
	Telegram *bool `json:"telegram"`
	WebPush  *bool `json:"webPush"`
	Ntfy     *bool `json:"ntfy"`
	Email    *bool `json:"email"`
}
