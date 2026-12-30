package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/notify/email"
	"checkin/server/internal/notify/ntfy"
	"checkin/server/internal/notify/webpush"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
)

type notificationChannelsAPI struct {
	store   notificationChannelsStore
	auth    *auth.Service
	service *reminders.Service
}

var emailVerificationCode = regexp.MustCompile(`^[0-9]{6}$`)

func (a *notificationChannelsAPI) userID(r *http.Request) domain.UserID {
	return a.auth.UserID(r.Context())
}

func (a *notificationChannelsAPI) state(w http.ResponseWriter, r *http.Request) {
	state, err := a.service.ChannelState(r.Context(), a.userID(r))
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	sendJSON(w, http.StatusOK, state)
}

func (a *notificationChannelsAPI) patch(w http.ResponseWriter, r *http.Request) {
	var input domain.NotificationChannelsPatch
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.Telegram == nil && input.WebPush == nil && input.Ntfy == nil && input.Email == nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите хотя бы один способ получения уведомлений.", "")
		return
	}
	a.changed(w, r, a.store.PatchNotificationChannels(r.Context(), a.userID(r), input))
}

type pushSubscriptionRequest struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256DH string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
}

func (a *notificationChannelsAPI) pushSubscription(w http.ResponseWriter, r *http.Request, input pushSubscriptionRequest) (domain.WebPushSubscription, bool) {
	sub := domain.WebPushSubscription{
		UserID: a.userID(r), Endpoint: strings.TrimSpace(input.Endpoint), P256DH: input.Keys.P256DH,
		Auth: input.Keys.Auth, CreatedAt: domain.Timestamp(),
	}
	if len(sub.P256DH) > 100 || len(sub.Auth) > 32 || webpush.ValidateSubscription(sub) != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Не удалось прочитать подписку браузера.", "endpoint")
		return sub, false
	}
	auth, err := a.service.EncryptWebPushAuth(sub.Auth)
	if err != nil {
		notificationChannelError(w, r, err)
		return sub, false
	}
	sub.Auth = auth
	return sub, true
}

func (a *notificationChannelsAPI) registerDevice(w http.ResponseWriter, r *http.Request) {
	var input struct {
		pushSubscriptionRequest
		DeviceLabel string `json:"deviceLabel"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	sub, ok := a.pushSubscription(w, r, input.pushSubscriptionRequest)
	if !ok {
		return
	}
	sub.DeviceLabel = strings.TrimSpace(input.DeviceLabel)
	if utf8.RuneCountInString(sub.DeviceLabel) > 100 || strings.IndexFunc(sub.DeviceLabel, func(r rune) bool { return r < 32 }) >= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите название устройства до 100 символов.", "deviceLabel")
		return
	}
	a.changed(w, r, a.store.SaveWebPushSubscription(r.Context(), sub))
}

func (a *notificationChannelsAPI) unsubscribeDevice(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Endpoint string `json:"endpoint"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := a.store.UnsubscribeWebPush(r.Context(), a.userID(r), strings.TrimSpace(input.Endpoint)); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *notificationChannelsAPI) renewDevice(w http.ResponseWriter, r *http.Request) {
	var input struct {
		pushSubscriptionRequest
		OldEndpoint string `json:"oldEndpoint"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	sub, ok := a.pushSubscription(w, r, input.pushSubscriptionRequest)
	if !ok {
		return
	}
	a.changed(w, r, a.store.RenewWebPushSubscription(r.Context(), strings.TrimSpace(input.OldEndpoint), sub))
}

func (a *notificationChannelsAPI) deleteDevice(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		handleError(w, r, store.ErrNotFound)
		return
	}
	a.changed(w, r, a.store.DeleteWebPushSubscription(r.Context(), a.userID(r), id))
}

func (a *notificationChannelsAPI) saveNtfy(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ServerURL  string  `json:"serverUrl"`
		Topic      string  `json:"topic"`
		Token      *string `json:"token"`
		ClearToken bool    `json:"clearToken"`
		Enabled    *bool   `json:"enabled"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Topic = strings.TrimSpace(input.Topic)
	u, err := ntfy.Validate(input.ServerURL, input.Topic)
	if err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите публичный адрес HTTPS и название темы ntfy.", "serverUrl")
		return
	}
	var encrypted *string
	switch {
	case input.Token != nil && (input.ClearToken || *input.Token == "" || !ntfy.ValidToken(*input.Token)):
		sendError(w, http.StatusBadRequest, "validation_error", "Проверьте ключ доступа ntfy.", "token")
		return
	case input.ClearToken:
		encrypted = new("")
	case input.Token != nil:
		secret, err := a.service.EncryptNtfyToken(*input.Token)
		if err != nil {
			notificationChannelError(w, r, err)
			return
		}
		encrypted = &secret
	}
	a.changed(w, r, a.store.SaveNtfyConfig(r.Context(), a.userID(r), strings.TrimRight(u.String(), "/"), input.Topic, encrypted, input.Enabled))
}

func (a *notificationChannelsAPI) deleteNtfy(w http.ResponseWriter, r *http.Request) {
	a.changed(w, r, a.store.SaveNtfyConfig(r.Context(), a.userID(r), "", "", new(""), new(false)))
}

func (a *notificationChannelsAPI) requestEmail(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Address string `json:"address"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	address, err := email.Address(input.Address)
	if err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите адрес электронной почты.", "address")
		return
	}
	err = a.service.RequestNotificationEmail(r.Context(), a.userID(r), address)
	a.changed(w, r, err)
}

func (a *notificationChannelsAPI) confirmEmail(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Code = strings.TrimSpace(input.Code)
	if !emailVerificationCode.MatchString(input.Code) {
		notificationChannelError(w, r, store.ErrEmailVerificationCode)
		return
	}
	a.changed(w, r, a.service.ConfirmNotificationEmail(r.Context(), a.userID(r), input.Code))
}

func (a *notificationChannelsAPI) deleteEmail(w http.ResponseWriter, r *http.Request) {
	a.changed(w, r, a.store.DeleteNotificationEmail(r.Context(), a.userID(r)))
}

func (a *notificationChannelsAPI) test(channel domain.NotificationChannel) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := a.service.TestChannel(r.Context(), a.userID(r), channel); err != nil {
			notificationChannelError(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *notificationChannelsAPI) changed(w http.ResponseWriter, r *http.Request, err error) {
	if err != nil {
		notificationChannelError(w, r, err)
		return
	}
	a.state(w, r)
}

func notificationChannelError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, store.ErrPushSubscriptionLimit):
		sendError(w, http.StatusConflict, "subscription_limit", "Можно подключить до 10 устройств.", "")
	case errors.Is(err, store.ErrEmailVerificationRate):
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "verification_rate_limit", "Запросите новый код через минуту.", "")
	case errors.Is(err, store.ErrEmailVerificationCode):
		sendError(w, http.StatusBadRequest, "invalid_verification_code", "Код неверный или срок его действия истёк.", "code")
	case errors.Is(err, reminders.ErrChannelNotReady):
		sendError(w, http.StatusServiceUnavailable, "notification_channel_unavailable", "Сначала настройте этот способ получения уведомлений.", "")
	case reminders.IsChannelDeliveryError(err):
		sendError(w, http.StatusBadGateway, "notification_delivery_failed", "Не удалось отправить уведомление. Проверьте настройки.", "")
	default:
		handleError(w, r, err)
	}
}
