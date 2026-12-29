package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/inboundemail"
	"checkin/server/internal/store"
)

const maxInboundEmailBodyBytes = 256 << 10

// InboundEmailNotifier sends one short Telegram notice with save/hide buttons.
type InboundEmailNotifier interface {
	NotifyInboundEmailDraft(ctx context.Context, chatID int64, carID domain.CarID, carName string, draft store.InboundEmailDraft) error
}

// InboundEmailConfirmationNotifier optionally forwards a short Gmail
// forwarding confirmation code to the owner.
type InboundEmailConfirmationNotifier interface {
	NotifyInboundEmailConfirmation(ctx context.Context, chatID int64, carID domain.CarID, carName, code string) error
}

type inboundEmailDraftResponse struct {
	store.InboundEmailDraft
	Liters *float64 `json:"liters"`
	Source string   `json:"source"`
}

func inboundDraftJSON(draft store.InboundEmailDraft) inboundEmailDraftResponse {
	return inboundEmailDraftResponse{InboundEmailDraft: draft, Liters: domain.Liters(draft.LitersMilli), Source: draft.Source()}
}

type inboundEmailStatusResponse struct {
	Available      bool                        `json:"available"`
	Address        string                      `json:"address"`
	LastReceivedAt *time.Time                  `json:"lastReceivedAt"`
	PendingDrafts  []inboundEmailDraftResponse `json:"pendingDrafts"`
}

type inboundEmailAddressResponse struct {
	Address   string    `json:"address"`
	CreatedAt time.Time `json:"createdAt"`
}

type inboundEmailIngestResponse struct {
	Created bool                       `json:"created"`
	Draft   *inboundEmailDraftResponse `json:"draft,omitempty"`
	Ignored string                     `json:"ignored,omitempty"`
}

func (a *integrationsAPI) inboundEmailAvailable() bool {
	return a.inboundEmailDomain != "" && a.inboundEmailWebhookSecret != ""
}

func (a *integrationsAPI) inboundAddress(localPart string) string {
	return localPart + "@" + a.inboundEmailDomain
}

func requireInboundOwner(scope domain.CarScope) error {
	if scope.ActorID != scope.UserID {
		return store.ErrCarForbidden
	}
	return nil
}

func generateInboundLocalPart() (string, error) {
	var random [8]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	return "chk-" + hex.EncodeToString(random[:]), nil
}

func (a *integrationsAPI) inboundEmailStatus(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := requireInboundOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	currency, err := scope.integrations.Currency(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	response := inboundEmailStatusResponse{
		Available:     a.inboundEmailAvailable() && currency == "RUB",
		PendingDrafts: []inboundEmailDraftResponse{},
	}
	if response.Available {
		alias, err := a.store.InboundEmailAlias(r.Context(), scope.CarScope)
		if err == nil {
			response.Address = a.inboundAddress(alias.LocalPart)
			response.LastReceivedAt = alias.LastReceivedAt
		} else if !errors.Is(err, store.ErrNotFound) {
			handleError(w, r, err)
			return
		}
	}
	drafts, err := scope.integrations.InboundEmailDrafts(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	response.PendingDrafts = make([]inboundEmailDraftResponse, len(drafts))
	for i, draft := range drafts {
		response.PendingDrafts[i] = inboundDraftJSON(draft)
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *integrationsAPI) issueInboundEmailAddress(w http.ResponseWriter, r *http.Request) {
	if !requireRUBSource(w, r) {
		return
	}
	if !a.inboundEmailAvailable() {
		sendError(w, http.StatusServiceUnavailable, "inbound_email_disabled", "Приём чеков по почте не настроен.", "")
		return
	}
	scope := carRequest(r)
	if err := requireInboundOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	localPart, err := generateInboundLocalPart()
	if err != nil {
		internalError(w, r, err)
		return
	}
	alias, err := a.store.IssueInboundEmailAlias(r.Context(), scope.CarScope, localPart, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	sendJSON(w, http.StatusCreated, inboundEmailAddressResponse{
		Address:   a.inboundAddress(alias.LocalPart),
		CreatedAt: alias.CreatedAt,
	})
}

func (a *integrationsAPI) revokeInboundEmailAddress(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := requireInboundOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	if err := a.store.RevokeInboundEmailAlias(r.Context(), scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *integrationsAPI) confirmInboundEmailDraft(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := requireInboundOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var options store.InboundDraftConfirmOptions
	if !decodeOptionalJSON(w, r, &options) {
		return
	}
	result, err := scope.integrations.ReviewInboundDraft(r.Context(), id, options)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(result.Created && !result.Replayed), struct {
		expenseResponse
		inboundDraftConfirmation
		Created bool `json:"created"`
	}{expenseJSON(result.Expense), inboundDraftConfirmation{result.ConfirmationID, result.UndoExpiresAt}, result.Created})
}

type inboundDraftConfirmation struct {
	ConfirmationID string     `json:"confirmationId"`
	UndoExpiresAt  *time.Time `json:"undoExpiresAt,omitempty"`
}

type inboundDraftBatchResult struct {
	*inboundDraftConfirmation
	DraftID int64            `json:"draftId"`
	Status  string           `json:"status"`
	Expense *expenseResponse `json:"expense,omitempty"`
	Error   *errorDetail     `json:"error,omitempty"`
}

func (a *integrationsAPI) confirmInboundEmailDraftBatch(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := requireInboundOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	var body itemList[struct {
		DraftID int64 `json:"draftId"`
		store.InboundDraftConfirmOptions
	}]
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.Items) < 1 || len(body.Items) > 100 {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите от 1 до 100 черновиков.", "items")
		return
	}
	results := make([]inboundDraftBatchResult, len(body.Items))
	for i, item := range body.Items {
		result, err := scope.integrations.ReviewInboundDraft(r.Context(), item.DraftID, item.InboundDraftConfirmOptions)
		output := &results[i]
		output.DraftID = item.DraftID
		if err != nil {
			output.Status = "error"
			output.Error = inboundDraftBatchError(r, err)
			continue
		}
		output.Status = "linked"
		if result.Created {
			output.Status = "created"
		}
		expense := expenseJSON(result.Expense)
		output.Expense = &expense
		output.inboundDraftConfirmation = &inboundDraftConfirmation{result.ConfirmationID, result.UndoExpiresAt}
	}
	sendJSON(w, http.StatusOK, struct {
		Results []inboundDraftBatchResult `json:"results"`
	}{results})
}

func inboundDraftBatchError(r *http.Request, err error) *errorDetail {
	var validation *domain.ValidationError
	switch {
	case errors.As(err, &validation):
		return &errorDetail{Code: "validation_error", Message: validation.Message, Field: validation.Field}
	case errors.Is(err, store.ErrNotFound):
		return &errorDetail{Code: "not_found", Message: "Запись не найдена."}
	case errors.Is(err, store.ErrInboundDraftClosed):
		return &errorDetail{Code: "draft_closed", Message: "Этот черновик чека уже обработан или скрыт."}
	default:
		slog.ErrorContext(r.Context(), "inbound draft batch item could not be confirmed", "route", r.Pattern)
		return &errorDetail{Code: "internal_error", Message: "Не удалось подтвердить черновик. Повторите попытку."}
	}
}

func (a *integrationsAPI) undoInboundEmailDraft(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var body struct {
		ConfirmationID string `json:"confirmationId"`
	}
	if !decodeOptionalJSON(w, r, &body) {
		return
	}
	if err := carRequest(r).integrations.UndoInboundDraft(r.Context(), id, body.ConfirmationID); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *integrationsAPI) dismissInboundEmailDraft(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := requireInboundOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := scope.integrations.DismissInboundDraft(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func inboundBearerSecret(headers []string) string {
	if len(headers) != 1 {
		return ""
	}
	scheme, token, ok := strings.Cut(headers[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return ""
	}
	return strings.TrimSpace(token)
}

func validInboundSecret(presented, expected string) bool {
	if presented == "" || expected == "" {
		return false
	}
	provided := sha256.Sum256([]byte(presented))
	want := sha256.Sum256([]byte(expected))
	return subtle.ConstantTimeCompare(provided[:], want[:]) == 1
}

func parseInboundRecipient(raw, domain string) (string, bool) {
	value := strings.TrimSpace(raw)
	if start := strings.LastIndex(value, "<"); start >= 0 {
		end := strings.Index(value[start:], ">")
		if end < 0 {
			return "", false
		}
		value = value[start+1 : start+end]
	}
	value = strings.TrimSpace(value)
	if strings.Count(value, "@") != 1 {
		return "", false
	}
	local, host, _ := strings.Cut(value, "@")
	local = strings.ToLower(strings.TrimSpace(local))
	host = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	expected := strings.ToLower(strings.TrimSpace(domain))
	if expected == "" || host != expected {
		return "", false
	}
	if local == "" || len(local) > 80 || strings.ContainsAny(local, " \t\r\n<>\"@,") {
		return "", false
	}
	return local, true
}

func normalizeInboundText(value string) string {
	return strings.Join(strings.Fields(strings.ToLower(value)), " ")
}

func inboundFingerprint(msg inboundemail.Message, receipt inboundemail.Receipt, localPart string) string {
	if messageID := strings.TrimSpace(msg.MessageID); messageID != "" {
		sum := sha256.Sum256([]byte("mid:" + messageID))
		return hex.EncodeToString(sum[:])
	}
	body := strings.TrimSpace(msg.Text)
	htmlBody := inboundemail.HTMLToText(msg.HTML)
	if htmlBody != "" && htmlBody != body {
		if body == "" {
			body = htmlBody
		} else {
			body += "\n" + htmlBody
		}
	}
	liters := ""
	if receipt.LitersMilli != nil {
		liters = strconv.FormatInt(*receipt.LitersMilli, 10)
	}
	// Do not include a date fallback from "today": the same message retried
	// after midnight must keep the same fingerprint. The body itself carries
	// any receipt date or time for different receipts.
	seed := strings.Join([]string{
		localPart,
		normalizeInboundText(msg.From),
		normalizeInboundText(msg.Subject),
		normalizeInboundText(body),
		strconv.FormatInt(int64(receipt.AmountKopecks), 10),
		string(receipt.Category),
		receipt.Merchant,
		liters,
	}, "\n")
	sum := sha256.Sum256([]byte("msg:" + seed))
	return hex.EncodeToString(sum[:])
}

func (a *integrationsAPI) hookInboundEmail(w http.ResponseWriter, r *http.Request) {
	if !a.inboundEmailAvailable() {
		sendError(w, http.StatusServiceUnavailable, "inbound_email_disabled", "Приём чеков по почте не настроен.", "")
		return
	}
	if !validInboundSecret(inboundBearerSecret(r.Header.Values("Authorization")), a.inboundEmailWebhookSecret) {
		w.Header().Set("WWW-Authenticate", `Bearer realm="checkin-inbound-email"`)
		sendError(w, http.StatusUnauthorized, "unauthorized", "Недействительный ключ приёма писем.", "")
		return
	}
	var message inboundemail.Message
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxInboundEmailBodyBytes), &message,
		"from", "subject", "text", "html", "messageId") {
		return
	}
	localPart, ok := parseInboundRecipient(message.To, a.inboundEmailDomain)
	if !ok {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите адрес получателя.", "to")
		return
	}
	target, err := a.store.InboundEmailAliasByLocalPart(r.Context(), localPart)
	if errors.Is(err, store.ErrNotFound) {
		sendError(w, http.StatusNotFound, "not_found", "Этот адрес приёма чеков не включён.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	if code, confirmation := inboundemail.ForwardingConfirmation(message); confirmation {
		if notifier, ok := a.inboundEmailNotifier.(InboundEmailConfirmationNotifier); ok && target.TelegramID > 0 {
			notifyCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			err = notifier.NotifyInboundEmailConfirmation(notifyCtx, target.TelegramID, target.CarID, target.CarName, code)
			cancel()
			if err != nil {
				slog.Warn("send inbound email confirmation notification", "error", err)
			}
		}
		sendJSON(w, http.StatusOK, inboundEmailIngestResponse{Ignored: "forwarding_confirmation"})
		return
	}
	now := time.Now()
	receipt, err := inboundemail.Parse(message, now)
	if errors.Is(err, inboundemail.ErrRefund) {
		sendJSON(w, http.StatusOK, inboundEmailIngestResponse{Ignored: "refund"})
		return
	}
	if errors.Is(err, inboundemail.ErrForeignCurrency) {
		sendJSON(w, http.StatusOK, inboundEmailIngestResponse{Ignored: "foreign_currency"})
		return
	}
	if errors.Is(err, inboundemail.ErrNoAmount) {
		sendJSON(w, http.StatusOK, inboundEmailIngestResponse{Ignored: "no_amount"})
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	draft, created, err := a.store.CreateInboundEmailDraft(r.Context(), store.InboundEmailDraftInput{
		CarID:         target.CarID,
		UserID:        target.UserID,
		LocalPart:     localPart,
		Fingerprint:   inboundFingerprint(message, receipt, localPart),
		Date:          receipt.Date,
		AmountKopecks: receipt.AmountKopecks,
		Category:      receipt.Category,
		Merchant:      receipt.Merchant,
		LitersMilli:   receipt.LitersMilli,
		Comment:       receipt.Comment,
		SourceLabel:   receipt.SourceLabel,
	}, now)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created && a.inboundEmailNotifier != nil && target.TelegramID > 0 {
		notifyCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		err = a.inboundEmailNotifier.NotifyInboundEmailDraft(notifyCtx, target.TelegramID, target.CarID, target.CarName, draft)
		cancel()
		if err != nil {
			slog.Warn("send inbound email draft notification", "error", err)
		}
	}
	mapped := inboundDraftJSON(draft)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	sendJSON(w, status, inboundEmailIngestResponse{Created: created, Draft: &mapped})
}
