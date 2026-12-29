package httpapi

import (
	"net/http"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
	"checkin/server/internal/store"
	"checkin/server/internal/webhooks"
)

type webhooksAPI struct {
	store  webhookStore
	auth   *auth.Service
	cipher *webhooks.Cipher
}

type webhookCreateRequest struct {
	CarID   *int64   `json:"carId"`
	URL     string   `json:"url"`
	Events  []string `json:"events"`
	Enabled *bool    `json:"enabled"`
}

type webhookPatchRequest struct {
	URL     *string   `json:"url"`
	Events  *[]string `json:"events"`
	Enabled *bool     `json:"enabled"`
}

func (a *webhooksAPI) userID(r *http.Request) domain.UserID {
	return a.auth.UserID(r.Context())
}

func (a *webhooksAPI) list(w http.ResponseWriter, r *http.Request) {
	items, err := a.store.Webhooks(r.Context(), a.userID(r))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Webhook]{items})
}

func (a *webhooksAPI) create(w http.ResponseWriter, r *http.Request) {
	if a.cipher == nil {
		sendError(w, http.StatusServiceUnavailable, "webhooks_unavailable", "Отправка уведомлений о событиях не настроена на сервере.", "")
		return
	}
	var input webhookCreateRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	parsed, err := outbound.ValidatePublicHTTPSURL(input.URL)
	if err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите публичный HTTPS-адрес для уведомлений.", "url")
		return
	}
	secret, err := webhooks.GenerateSecret()
	if err != nil {
		internalError(w, r, err)
		return
	}
	encrypted, err := a.cipher.Seal(secret)
	if err != nil {
		internalError(w, r, err)
		return
	}
	item, err := a.store.CreateWebhook(r.Context(), a.userID(r), store.WebhookInput{
		CarID: input.CarID, URL: parsed.String(), Events: input.Events, Enabled: input.Enabled,
	}, encrypted)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, struct {
		Webhook domain.Webhook `json:"webhook"`
		Secret  string         `json:"secret"`
	}{item, secret})
}

func (a *webhooksAPI) update(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input webhookPatchRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	patch := store.WebhookPatch{Events: input.Events, Enabled: input.Enabled}
	if input.URL != nil {
		parsed, err := outbound.ValidatePublicHTTPSURL(*input.URL)
		if err != nil {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите публичный HTTPS-адрес для уведомлений.", "url")
			return
		}
		value := parsed.String()
		patch.URL = &value
	}
	item, err := a.store.UpdateWebhook(r.Context(), a.userID(r), id, patch)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, item)
}

func (a *webhooksAPI) remove(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteWebhook(r.Context(), a.userID(r), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *webhooksAPI) deliveries(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	items, err := a.store.WebhookDeliveries(r.Context(), a.userID(r), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.WebhookDelivery]{items})
}
