package httpapi

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
)

type watchParseResponse struct {
	CarName        string              `json:"carName"`
	Kind           domain.WatchKind    `json:"kind"`
	Date           string              `json:"date"`
	IdempotencyKey string              `json:"idempotencyKey"`
	Fields         []domain.WatchField `json:"fields"`
}

type watchPendingResponse struct {
	Pending *store.WatchPending `json:"pending,omitempty"`
}

func generateWatchIdempotencyKey() string {
	var random [16]byte
	_, _ = rand.Read(random[:])
	return "w_" + hex.EncodeToString(random[:])
}

func decodeEmptyHookJSON(w http.ResponseWriter, r *http.Request) bool {
	if r.Body == nil || r.Body == http.NoBody {
		return true
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHookJSONBodyBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите фразу и повторите.", "")
		} else {
			sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать данные команды. Попробуйте запустить команду заново.", "")
		}
		return false
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return true
	}
	var input struct{}
	return decodeJSONReader(w, bytes.NewReader(data), &input)
}

func (a *integrationsAPI) hookWatchParse(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Text string `json:"text"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxHookJSONBodyBytes), &input) {
		return
	}
	text := strings.TrimSpace(input.Text)
	if text == "" || strings.ContainsRune(text, 0) {
		sendError(w, http.StatusBadRequest, "validation_error", "Продиктуйте фразу для записи.", "text")
		return
	}
	if err := domain.ValidateLength("text", text, domain.MaxSymptomNote); err != nil {
		handleError(w, r, err)
		return
	}
	now := time.Now()
	carName, err := carRequest(r).integrations.WatchCarName(r.Context(), automationTokenID(r), now)
	if err != nil {
		handleHookError(w, r, err)
		return
	}
	parsed := intake.ParseWatchText(text, now)
	sendJSON(w, http.StatusOK, watchParseResponse{
		CarName:        carName,
		Kind:           parsed.Kind,
		Date:           parsed.Date,
		IdempotencyKey: generateWatchIdempotencyKey(),
		Fields:         parsed.Fields,
	})
}

func (a *integrationsAPI) hookWatchPending(w http.ResponseWriter, r *http.Request) {
	pending, err := carRequest(r).integrations.PendingWatchEntry(r.Context(), automationTokenID(r), time.Now())
	if err != nil {
		handleHookError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, watchPendingResponse{Pending: pending})
}

func (a *integrationsAPI) hookWatchPrepare(w http.ResponseWriter, r *http.Request) {
	key, ok := rawHookIdempotencyKey(w, r)
	if !ok {
		return
	}
	var input struct {
		Kind   domain.WatchKind  `json:"kind"`
		Date   string            `json:"date"`
		Fields map[string]string `json:"fields"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxHookJSONBodyBytes), &input) {
		return
	}
	now := time.Now()
	payload, err := domain.ValidateWatchPrepare(input.Kind, input.Date, domain.MaxClientDate(now), input.Fields)
	if err != nil {
		handleError(w, r, err)
		return
	}
	pending, err := carRequest(r).integrations.PrepareWatchEntry(r.Context(), automationTokenID(r), key, payload, now)
	if err != nil {
		handleHookError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, watchPendingResponse{Pending: &pending})
}

func (a *integrationsAPI) hookWatchConfirm(w http.ResponseWriter, r *http.Request) {
	key, ok := rawHookIdempotencyKey(w, r)
	if !ok {
		return
	}
	if !decodeEmptyHookJSON(w, r) {
		return
	}
	receipt, err := carRequest(r).integrations.ConfirmWatchEntry(r.Context(), automationTokenID(r), key, time.Now())
	if err != nil {
		handleHookError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(receipt.Created), hookResponse{
		ID:      receipt.ID,
		Created: receipt.Created,
		Message: "Записано",
	})
}

func (a *integrationsAPI) hookWatchClose(w http.ResponseWriter, r *http.Request) {
	key, ok := rawHookIdempotencyKey(w, r)
	if !ok {
		return
	}
	if !decodeEmptyHookJSON(w, r) {
		return
	}
	if err := carRequest(r).integrations.CloseWatchEntry(r.Context(), automationTokenID(r), key, time.Now()); err != nil {
		handleHookError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct{}{})
}
