package httpapi

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const (
	automationTokenPrefix       = "cka_"
	automationTokenBytes        = 32
	maxHookJSONBodyBytes        = 4 << 10
	maxTelemetryHookBodyBytes   = 16 << 10
	maxOBDTripHookBodyBytes     = 5 << 20
	maxOBDTripUncompressedBytes = 10 << 20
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
		prefix + "/hooks/inbound-email",
		prefix + "/hooks/bank-notice",
		prefix + "/hooks/widget-summary",
		prefix + "/hooks/telemetry",
		prefix + "/hooks/obd-trips":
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
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите тип подключения.", "scope")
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
		scope, err := caraccess.Authorize(r.Context(), a.store, a.accessGate.refresh(), auth.Scope.UserID, auth.Scope.CarID, store.PermRecord)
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

func (a *integrationsAPI) hookTelemetry(w http.ResponseWriter, r *http.Request) {
	var event domain.TelemetryEvent
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxTelemetryHookBodyBytes), &event) {
		return
	}
	stored, created, err := carRequest(r).garage.IngestTelemetry(r.Context(), event)
	if err != nil {
		if errors.Is(err, store.ErrIdempotencyConflict) {
			sendError(w, http.StatusConflict, "idempotency_conflict", "Этот идентификатор уже сохранён другим подключением.", "externalId")
			return
		}
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), stored)
}

func (a *integrationsAPI) hookOBDTrip(w http.ResponseWriter, r *http.Request) {
	body := http.MaxBytesReader(w, r.Body, maxOBDTripHookBodyBytes)
	var src io.Reader = body
	switch strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))) {
	case "", "identity":
	case "gzip":
		reader, err := gzip.NewReader(body)
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст или уменьшите файл и попробуйте снова.", "")
			} else {
				sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать переданные данные. Обновите страницу и повторите действие.", "")
			}
			return
		}
		defer reader.Close()
		src = http.MaxBytesReader(w, reader, maxOBDTripUncompressedBytes)
	default:
		sendError(w, http.StatusUnsupportedMediaType, "unsupported_encoding", "Поддерживается только сжатие gzip.", "Content-Encoding")
		return
	}
	var trip domain.OBDTripIngest
	if !decodeJSONReader(w, src, &trip, "endedAt", "vin", "odometerKm") {
		return
	}
	stored, created, err := carRequest(r).garage.IngestOBDTrip(r.Context(), trip)
	if err != nil {
		if errors.Is(err, store.ErrIdempotencyConflict) {
			sendError(w, http.StatusConflict, "idempotency_conflict", "Этот идентификатор уже сохранён другим подключением.", "id")
			return
		}
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), stored)
}

type bankNoticeHookResponse struct {
	Created bool                       `json:"created"`
	Draft   *inboundEmailDraftResponse `json:"draft,omitempty"`
	Ignored string                     `json:"ignored,omitempty"`
	Message string                     `json:"message"`
}

func bankNoticeFingerprint(text string, notice banknotice.Notice, carID domain.CarID) string {
	noticeDate := ""
	if banknotice.HasExplicitDate(text) {
		noticeDate = notice.Date
	}
	seed := strings.Join([]string{
		"bank-notice",
		strconv.FormatInt(int64(carID), 10),
		noticeDate,
		strconv.FormatInt(int64(notice.Amount), 10),
		string(notice.Category),
		notice.Merchant,
		normalizeInboundText(text),
	}, "\n")
	sum := sha256.Sum256([]byte(seed))
	return hex.EncodeToString(sum[:])
}

func (a *integrationsAPI) hookBankNotice(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Text string  `json:"text"`
		Date *string `json:"date"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxHookJSONBodyBytes), &input) {
		return
	}
	text := strings.TrimSpace(input.Text)
	if text == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Вставьте текст уведомления банка.", "text")
		return
	}
	if utf8.RuneCountInString(text) > 2048 {
		sendError(w, http.StatusBadRequest, "validation_error", "Текст уведомления слишком длинный.", "text")
		return
	}
	date, ok := parseHookDate(w, r, input.Date)
	if !ok {
		return
	}
	now := time.Now()
	parseAt := now
	if date != "" {
		parsed, err := time.Parse(time.DateOnly, date)
		if err != nil {
			handleError(w, r, &domain.ValidationError{Field: "date", Message: "Дата указана неверно."})
			return
		}
		parseAt = parsed
	}
	notice := banknotice.Parse(text, parseAt)
	switch notice.Kind {
	case banknotice.Purchase:
	case banknotice.Statement:
		sendJSON(w, http.StatusOK, bankNoticeHookResponse{Ignored: "statement", Message: "Выписка не создаёт черновик."})
		return
	case banknotice.Skip:
		sendJSON(w, http.StatusOK, bankNoticeHookResponse{Ignored: "skip", Message: "Это не покупка. Черновик не создан."})
		return
	case banknotice.Clarify:
		sendJSON(w, http.StatusOK, bankNoticeHookResponse{Ignored: "clarify", Message: "Не удалось определить одну покупку с суммой и продавцом."})
		return
	default:
		sendJSON(w, http.StatusOK, bankNoticeHookResponse{Ignored: "not_bank_notice", Message: "Это не уведомление о покупке."})
		return
	}
	// Fingerprint only what the notice itself contains. An undated notice must
	// keep the same fingerprint when the same text is reposted on a later day.
	fingerprint := bankNoticeFingerprint(text, notice, carRequest(r).CarID)
	if notice.Date == "" {
		notice.Date = parseAt.Format(time.DateOnly)
	}
	if notice.Date > domain.MaxClientToday() {
		sendError(w, http.StatusBadRequest, "validation_error", "Дата не может быть в будущем.", "text")
		return
	}
	if !requireRUBSource(w, r) {
		return
	}
	scope := carRequest(r).CarScope
	category := notice.Category
	if !category.Valid() {
		category = domain.Other
	}
	draft, created, err := a.store.CreateBankNoticeDraft(r.Context(), store.InboundEmailDraftInput{
		CarID:         scope.CarID,
		UserID:        scope.UserID,
		Fingerprint:   fingerprint,
		Date:          notice.Date,
		AmountKopecks: notice.Amount,
		Category:      category,
		Merchant:      notice.Merchant,
		SourceLabel:   store.BankNoticeSourceLabel,
	}, now)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created && a.inboundEmailNotifier != nil {
		car, carErr := carRequest(r).vehicle.Car(r.Context())
		owner, ownerErr := a.store.User(r.Context(), scope.UserID)
		if carErr != nil {
			slog.Warn("load car for bank notice draft notification", "error", carErr)
		} else if ownerErr != nil {
			slog.Warn("load owner for bank notice draft notification", "error", ownerErr)
		} else if owner.TelegramID > 0 {
			notifyCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			err = a.inboundEmailNotifier.NotifyInboundEmailDraft(notifyCtx, owner.TelegramID, scope.CarID, car.Name, draft)
			cancel()
			if err != nil {
				slog.Warn("send bank notice draft notification", "error", err)
			}
		}
	}
	mapped := inboundDraftJSON(draft)
	status := http.StatusOK
	message := "Это уведомление уже ждёт подтверждения."
	if created {
		status = http.StatusCreated
		message = "Черновик создан. Подтвердите или скройте его в разделе чеков."
	}
	sendJSON(w, status, bankNoticeHookResponse{Created: created, Draft: &mapped, Message: message})
}

type widgetNextDue struct {
	Kind          string          `json:"kind"`
	Title         string          `json:"title"`
	Date          *string         `json:"date,omitempty"`
	OdometerKm    *int64          `json:"odometerKm,omitempty"`
	AmountKopecks *domain.Kopecks `json:"amountKopecks,omitempty"`
}

type widgetSummaryResponse struct {
	CarName           string         `json:"carName"`
	OdometerKm        int64          `json:"odometerKm"`
	Month             string         `json:"month"`
	MonthSpendKopecks *big.Int       `json:"monthSpendKopecks"`
	Currency          string         `json:"currency"`
	NextDue           *widgetNextDue `json:"nextDue"`
}

func compactWidgetTitle(raw string) string {
	title := strings.Join(strings.Fields(raw), " ")
	if utf8.RuneCountInString(title) <= 120 {
		return title
	}
	runes := []rune(title)
	return string(runes[:119]) + "…"
}

func pickWidgetNextDue(items []domain.MaintenanceItem, templates []domain.ExpenseTemplate, odometerKm int64, today string) *widgetNextDue {
	var best *widgetNextDue
	var bestDate string
	var bestHasDate bool
	var bestRemaining int64
	var bestHasRemaining bool
	consider := func(candidate widgetNextDue, remaining *int64) {
		hasDate := candidate.Date != nil && *candidate.Date != ""
		date := ""
		if hasDate {
			date = *candidate.Date
		}
		hasRemaining := remaining != nil
		rem := int64(0)
		if hasRemaining {
			rem = *remaining
		}
		// A mileage-only overdue service is due now, not after every future
		// dated payment or maintenance item.
		if !hasDate && hasRemaining && rem <= 0 {
			hasDate = true
			date = today
		}
		better := best == nil
		if !better {
			switch {
			case hasDate != bestHasDate:
				better = hasDate
			case hasDate:
				better = date < bestDate ||
					(date == bestDate && (candidate.Kind < best.Kind ||
						(candidate.Kind == best.Kind && hasRemaining && bestHasRemaining && rem < bestRemaining)))
			case hasRemaining && bestHasRemaining:
				better = rem < bestRemaining || (rem == bestRemaining && candidate.Kind < best.Kind)
			case hasRemaining != bestHasRemaining:
				better = hasRemaining
			}
		}
		if better {
			copyCandidate := candidate
			best = &copyCandidate
			bestDate = date
			bestHasDate = hasDate
			bestRemaining = rem
			bestHasRemaining = hasRemaining
		}
	}
	for _, item := range items {
		if item.Kind != domain.MaintenanceService {
			continue
		}
		title := compactWidgetTitle(item.Title)
		if title == "" {
			continue
		}
		var date *string
		for _, value := range []*string{item.DueDate, item.EstimatedDueDate} {
			if value != nil && *value != "" {
				copied := *value
				date = &copied
				break
			}
		}
		if date == nil && item.DueOdometerKm == nil {
			continue
		}
		var odometer *int64
		if item.DueOdometerKm != nil {
			copied := *item.DueOdometerKm
			odometer = &copied
		}
		var amount *domain.Kopecks
		for _, value := range []*domain.Kopecks{item.ExpectedAmountKopecks, item.LastAmountKopecks} {
			if value != nil && *value > 0 {
				copied := *value
				amount = &copied
				break
			}
		}
		var remaining *int64
		if item.KmRemaining != nil {
			copied := *item.KmRemaining
			remaining = &copied
		} else if item.DueOdometerKm != nil {
			copied := *item.DueOdometerKm - odometerKm
			remaining = &copied
		}
		consider(widgetNextDue{Kind: "maintenance", Title: title, Date: date, OdometerKm: odometer, AmountKopecks: amount}, remaining)
	}
	for _, template := range templates {
		if template.RecurrenceKind == "" || template.NextDueDate == nil || *template.NextDueDate == "" {
			continue
		}
		title := compactWidgetTitle(template.Name)
		if title == "" {
			continue
		}
		date := *template.NextDueDate
		var amount *domain.Kopecks
		if template.Amount != nil && *template.Amount > 0 {
			copied := *template.Amount
			amount = &copied
		}
		consider(widgetNextDue{Kind: "payment", Title: title, Date: &date, AmountKopecks: amount}, nil)
	}
	return best
}

func (a *integrationsAPI) hookWidgetSummary(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	today := domain.Today()
	car, items, err := carRequest(r).maintenanceSchedule.Maintenance(ctx, today)
	if err != nil {
		handleError(w, r, err)
		return
	}
	templates, err := carRequest(r).templatesReminders.Templates(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	month := domain.CurrentMonth()
	summary, err := carRequest(r).finance.SummaryForPeriod(ctx, month, domain.SummaryMonth)
	if err != nil {
		handleError(w, r, err)
		return
	}
	total := summary.TotalKopecks
	if total == nil {
		total = new(big.Int)
	}
	currency := car.Currency
	if currency == "" {
		currency = "RUB"
	}
	w.Header().Set("Cache-Control", "no-store")
	sendJSON(w, http.StatusOK, widgetSummaryResponse{
		CarName:           car.Name,
		OdometerKm:        car.OdometerKm,
		Month:             month,
		MonthSpendKopecks: total,
		Currency:          currency,
		NextDue:           pickWidgetNextDue(items, templates, car.OdometerKm, today),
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
