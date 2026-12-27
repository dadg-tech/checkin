package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const (
	automationTokenPrefix = "cka_"
	automationTokenBytes  = 32
	maxHookJSONBodyBytes  = 4 << 10
)

func isAutomationHookPath(path string) bool {
	switch path {
	case prefix + "/hooks/fuel",
		prefix + "/hooks/odometer",
		prefix + "/hooks/watch/parse",
		prefix + "/hooks/watch/pending",
		prefix + "/hooks/watch/prepare",
		prefix + "/hooks/watch/confirm",
		prefix + "/hooks/watch/close",
		prefix + "/hooks/inbound-email":
		return true
	}
	return false
}

type automationTokenIDKey struct{}

func automationTokenID(r *http.Request) int64 {
	id, _ := r.Context().Value(automationTokenIDKey{}).(int64)
	return id
}

type hookResponse struct {
	ID      int64  `json:"id"`
	Created bool   `json:"created"`
	Message string `json:"message"`
}

func generateAutomationToken() (string, [sha256.Size]byte) {
	var random [automationTokenBytes]byte
	rand.Read(random[:])
	token := automationTokenPrefix + hex.EncodeToString(random[:])
	return token, sha256.Sum256([]byte(token))
}

func automationBearerToken(headers []string) string {
	if len(headers) != 1 {
		return ""
	}
	scheme, token, ok := strings.Cut(headers[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") ||
		len(token) != len(automationTokenPrefix)+hex.EncodedLen(automationTokenBytes) ||
		!strings.HasPrefix(token, automationTokenPrefix) {
		return ""
	}
	return token
}

func (a *integrationsAPI) automationTokens(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.ActorID != scope.UserID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	items, err := a.store.AutomationTokens(r.Context(), scope.CarScope, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.AutomationToken]{items})
}

func (a *integrationsAPI) issueAutomationToken(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name  string                 `json:"name"`
		Scope domain.AutomationScope `json:"scope"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Введите название подключения.", "name")
		return
	}
	if err := domain.ValidateLength("name", name, 80); err != nil {
		handleError(w, r, err)
		return
	}
	if !input.Scope.Valid() {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите заправки, пробег или Apple Watch.", "scope")
		return
	}
	token, digest := generateAutomationToken()
	item, err := a.store.IssueAutomationToken(r.Context(), carRequest(r).CarScope, name, input.Scope, digest[:], time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, struct {
		Token string                `json:"token"`
		Item  store.AutomationToken `json:"item"`
	}{token, item})
}

func (a *integrationsAPI) revokeAutomationToken(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.ActorID != scope.UserID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := a.store.RevokeAutomationToken(r.Context(), scope.CarScope, id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func protectAutomationHook(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Values("Origin")) != 0 {
			sendError(w, http.StatusForbidden, "forbidden_origin", "Заголовок Origin не допускается для этого маршрута.", "")
			return
		}
		peer, err := netip.ParseAddrPort(r.RemoteAddr)
		if r.TLS == nil && (err != nil || !peer.Addr().Unmap().IsLoopback()) {
			sendError(w, http.StatusForbidden, "tls_required", "Автоматизация требует HTTPS или локальный прокси.", "")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *integrationsAPI) withAutomationScope(required domain.AutomationScope, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := automationBearerToken(r.Header.Values("Authorization"))
		if token == "" {
			w.Header().Set("WWW-Authenticate", `Bearer realm="checkin-automation"`)
			sendError(w, http.StatusUnauthorized, "unauthorized", "Ключ доступа не указан или истёк. Создайте новый в профиле и обновите настройку.", "")
			return
		}
		digest := sha256.Sum256([]byte(token))
		auth, err := a.store.AuthenticateAutomationToken(r.Context(), digest[:], time.Now())
		if errors.Is(err, store.ErrNotFound) {
			w.Header().Set("WWW-Authenticate", `Bearer realm="checkin-automation"`)
			sendError(w, http.StatusUnauthorized, "unauthorized", "Ключ доступа недействителен или истёк. Создайте новый в профиле и обновите настройку.", "")
			return
		}
		if err != nil {
			handleError(w, r, err)
			return
		}
		if auth.TokenScope != required {
			w.Header().Set("WWW-Authenticate", `Bearer realm="checkin-automation", error="insufficient_scope"`)
			sendError(w, http.StatusForbidden, "insufficient_scope", "Этот ключ не подходит для данной команды. Используйте ключ из нужного раздела в профиле.", "")
			return
		}
		if err := a.auth.Gate().EnsureFresh(r.Context(), auth.Scope.UserID); err != nil {
			handleError(w, r, err)
			return
		}
		scope, err := a.store.AuthorizeCar(r.Context(), auth.Scope.UserID, auth.Scope.CarID, store.PermRecord)
		if err != nil {
			handleError(w, r, err)
			return
		}
		ctx := store.WithActor(r.Context(), scope.ActorID)
		ctx = store.WithAnalyticsSource(ctx, "automation")
		ctx = context.WithValue(ctx, automationTokenIDKey{}, auth.TokenID)
		ctx = context.WithValue(ctx, carRequestKey{}, a.requestScope(scope))
		next(w, r.WithContext(ctx))
	}
}

func (a *integrationsAPI) hookFuel(w http.ResponseWriter, r *http.Request) {
	key, ok := hookIdempotencyKey(w, r, "fuel")
	if !ok {
		return
	}
	var input struct {
		LedgerCurrency string  `json:"ledgerCurrency"`
		AmountMinor    string  `json:"amountMinor"`
		AmountRub      string  `json:"amountRub"`
		Liters         string  `json:"liters"`
		OdometerKm     string  `json:"odometerKm"`
		Tank           string  `json:"tank"`
		Date           *string `json:"date"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxHookJSONBodyBytes), &input) {
		return
	}
	amount, err := domain.ParseAutomationAmount(input.AmountRub, input.AmountMinor, input.LedgerCurrency)
	if err != nil {
		handleError(w, r, err)
		return
	}
	litersML, err := domain.ParseAutomationLiters(input.Liters)
	if err != nil {
		handleError(w, r, err)
		return
	}
	odometerKm, err := domain.ParseAutomationOdometer(input.OdometerKm)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if input.Tank != "full" && input.Tank != "partial" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите тип заправки, full или partial.", "tank")
		return
	}
	date, ok := parseHookDate(w, r, input.Date)
	if !ok {
		return
	}

	expense := domain.Expense{
		LedgerCurrency: input.LedgerCurrency,
		Date:           date,
		Category:       domain.Fuel,
		Amount:         amount,
		LitersML:       &litersML,
		OdometerKm:     &odometerKm,
		IsFullTank:     input.Tank == "full",
		Source:         domain.Manual,
	}
	saved, created, err := carRequest(r).integrations.CreateAutomationFuel(r.Context(), expense, key)
	if err != nil {
		handleHookError(w, r, err)
		return
	}
	msg := "Заправка уже записана."
	if created {
		msg = "Заправка сохранена."
	}
	sendJSON(w, creationStatus(created), hookResponse{
		ID:      saved.ID,
		Created: created,
		Message: msg,
	})
}

func (a *integrationsAPI) hookOdometer(w http.ResponseWriter, r *http.Request) {
	key, ok := hookIdempotencyKey(w, r, "odometer")
	if !ok {
		return
	}
	var input struct {
		OdometerKm string     `json:"odometerKm"`
		Date       *string    `json:"date"`
		ObservedAt *time.Time `json:"observedAt"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxHookJSONBodyBytes), &input) {
		return
	}
	odometerKm, err := domain.ParseAutomationOdometer(input.OdometerKm)
	if err != nil {
		handleError(w, r, err)
		return
	}
	date, ok := parseHookDate(w, r, input.Date)
	if !ok {
		return
	}

	repo := carRequest(r).integrations
	var reading domain.Reading
	var created bool
	if input.ObservedAt != nil {
		if date != "" && date != input.ObservedAt.Format(time.DateOnly) {
			handleError(w, r, &domain.ValidationError{Field: "date", Message: "Дата должна совпадать с датой замера."})
			return
		}
		reading, created, err = repo.CaptureHomeAssistantMileage(r.Context(), odometerKm, *input.ObservedAt, key)
	} else {
		reading, created, err = repo.CreateAutomationReading(r.Context(), odometerKm, date, key)
	}
	if err != nil {
		handleHookError(w, r, err)
		return
	}
	msg := "Пробег уже записан."
	if created {
		msg = "Пробег записан."
	}
	sendJSON(w, creationStatus(created), hookResponse{
		ID:      reading.ID,
		Created: created,
		Message: msg,
	})
}

func rawHookIdempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	raw := r.Header.Get("Idempotency-Key")
	if utf8.RuneCountInString(raw) > 128 {
		sendError(w, http.StatusBadRequest, "validation_error", "Служебный ключ повтора слишком длинный (максимум 128 символов).", "Idempotency-Key")
		return "", false
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(r.Header.Values("Idempotency-Key")) != 1 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите заголовок Idempotency-Key.", "Idempotency-Key")
		return "", false
	}
	return trimmed, true
}

func hookIdempotencyKey(w http.ResponseWriter, r *http.Request, op string) (string, bool) {
	trimmed, ok := rawHookIdempotencyKey(w, r)
	if !ok {
		return "", false
	}
	sum := sha256.Sum256([]byte(trimmed))
	return fmt.Sprintf("auto:%s:%x", op, sum), true
}

func parseHookDate(w http.ResponseWriter, r *http.Request, raw *string) (string, bool) {
	if raw == nil {
		return "", true
	}
	date := strings.TrimSpace(*raw)
	if err := domain.ValidateDate("date", date); err != nil {
		handleError(w, r, err)
		return "", false
	}
	if date > domain.MaxClientToday() {
		sendError(w, http.StatusBadRequest, "validation_error", "Дата не может быть в будущем.", "date")
		return "", false
	}
	return date, true
}

func handleHookError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, store.ErrTokenUnauthorized):
		w.Header().Set("WWW-Authenticate", `Bearer realm="checkin-automation"`)
		sendError(w, http.StatusUnauthorized, "unauthorized", "Ключ доступа недействителен или истёк. Создайте новый в профиле и обновите настройку.", "")
	case errors.Is(err, store.ErrIdempotencyConflict):
		sendError(w, http.StatusConflict, "idempotency_conflict", "По этому ключу уже сохранена другая запись.", "Idempotency-Key")
	case errors.Is(err, store.ErrWatchPendingConflict):
		sendError(w, http.StatusConflict, "watch_pending_conflict", "Сначала завершите или отмените предыдущую отправку.", "Idempotency-Key")
	default:
		handleError(w, r, err)
	}
}
