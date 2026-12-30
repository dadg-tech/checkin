package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/fines"
	"checkin/server/internal/fxrates"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/httpapi/gen"
	"checkin/server/internal/intake"
	"checkin/server/internal/ops"
	"checkin/server/internal/pilot"
	"checkin/server/internal/receipts"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
	"checkin/server/internal/telemetry"
	"checkin/server/internal/uploads"
)

const prefix = "/api/v1"

type Config struct {
	DADGPay  *DADGPay
	Features *ModuleFeatures
	// OpenAIEnv supplies OpenAI settings when AI is nil. When both are nil, AI is disabled.
	OpenAIEnv func(string) string
	AI        *ai.Service

	SupportBotURL        string
	CommunityURL         string
	MCPSitesRedirectURL  string
	ClubDirectory        []store.ClubService
	Partners             []pilot.Partner
	WashDay              func() string
	Market               MarketSource
	FineProvider         fines.Provider
	DataDir              string
	Files                uploads.Store
	WebDistDir           string
	PublicURL            string
	ShopLinks            ShopLinksConfig
	BMWCoversDir         string
	AssetsBaseURL        string
	Reminders            *reminders.Service
	ReceiptRecognizer    receipts.Recognizer
	Intake               *intake.Engine
	Invitations          *store.Invitations
	Metrics              *ops.Metrics
	Watchdog             *ops.Watchdog
	ErrorTracker         *ops.ErrorTracker
	Poller               *ops.PollerMonitor
	ProcessHealth        ProcessHealth
	OpsToken             string
	InboundEmailDomain   string
	InboundEmailSecret   string
	InboundEmailNotifier InboundEmailNotifier
	FXSource             fxrates.Source
	// TelemetryCredentialsKey is a base64-encoded 32-byte AES key for connector
	// credentials. An empty key disables credential storage.
	TelemetryCredentialsKey string
	// TelemetryRegistry overrides provider adapters (tests only).
	TelemetryRegistry *telemetry.Registry
	// FuelCheckout enables the sandbox fuel checkout adapter when non-nil.
	FuelCheckout pilot.FuelCheckoutAdapter
	// WebhookSecretKey is a base64-encoded 32-byte AES key for webhook secrets.
	// An empty key disables webhook secret storage.
	WebhookSecretKey string
}

// API is the composition root: it embeds feature modules and route-level
// middleware so the HTTP mux can address handlers as a single value.
type API struct {
	billingStore billingStore
	dadgPay      *DADGPay
	*accessGate
	*opsAPI
	*sharingAPI
	*aiAPI
	*financeAPI
	*maintenanceAPI
	*integrationsAPI
	*garageAPI
	*handoffAPI
	*fleetAPI
	*authAPI
	fx        *fxAPI
	telemetry *telemetryService
	webhooks  *webhooksAPI
	channels  *notificationChannelsAPI
}

func New(db *store.Store, authService *auth.Service, config Config) http.Handler {
	a := buildAPI(db, authService, &config)
	mux := http.NewServeMux()
	register(mux, prefix+"/health", route{"GET", health})
	register(mux, prefix+"/ready", route{"GET", a.ready})
	issuer := mcpIssuer(config.PublicURL)
	var sitesRedirect string
	sitesCallback := publicHTTPSURL(config.MCPSitesRedirectURL)
	if sitesCallback != nil && sitesCallback.RawQuery != "" {
		sitesCallback = nil
	}
	if sitesCallback != nil {
		sitesRedirect = sitesCallback.String()
	}
	register(mux, prefix+"/info", route{"GET", appInfo(config, sitesCallback)})
	register(mux, prefix+"/expenses/csv/example", route{"GET", expensesCSVExample})
	oauth := mcpOAuth{authAPI: a.authAPI, store: db, issuer: issuer, sitesRedirect: sitesRedirect}
	oauthPublic := oauth.publicEndpoints()
	register(mux, prefix+"/auth/mcp/authorize", route{"GET", oauth.authorize}, route{"POST", oauth.authorize})
	mcpHandler := garagemcp.NewHTTPHandlerWithRefresh(db, oauth.issuer, func(ctx context.Context, userID domain.UserID) error {
		return a.ensureWritable(ctx, userID)
	}, a.accessGate.refresh())
	registerAccountRoutes(a, mux, authService, config.Invitations)
	registerCarRoutes(a, mux, config.PublicURL, config.Features == nil || a.integrationsAPI.features.Pilot)
	hooksHandler, opsHandler := registerHookAndOpsRoutes(a)
	return buildRootHandler(a, mux, authService, config, oauth, oauthPublic, mcpHandler, hooksHandler, opsHandler)
}

// Keep liveness independent of SQLite. Readiness reads a real table without exposing data.
func (a *opsAPI) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), time.Second)
	defer cancel()
	if err := a.store.Ready(ctx); err != nil {
		sendJSON(w, http.StatusServiceUnavailable, gen.ReadyResponse{Status: gen.Unavailable})
		return
	}
	sendJSON(w, http.StatusOK, gen.ReadyResponse{Status: gen.Ok})
}

func health(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Checkin-Garage-Scope", "account")
	w.Header().Set("X-Checkin-Product-Analytics", "1")
	sendJSON(w, http.StatusOK, gen.HealthResponse{Status: "ok"})
}

// Recheck the live checkout switch for previously opened pages. Never use a
// redirect destination from a request or forward login/invitation parameters.
func (a *authAPI) subscribe(w http.ResponseWriter, r *http.Request) {
	target := a.auth.Gate().TributeURL()
	if target == "" {
		target = "/?auth=access_unavailable"
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, target, http.StatusFound)
}

type ShopLinksConfig struct {
	KolesaDaromCPATemplate string `json:"kolesaDaromCpaTemplate,omitempty"`
	PartsAppURL            string `json:"partsAppUrl,omitempty"`
}

type SessionResponse struct {
	auth.Session
	BillingEnabled      bool             `json:"billingEnabled,omitempty"`
	Features            ModuleFeatures   `json:"features"`
	ShopLinks           *ShopLinksConfig `json:"shopLinks,omitempty"`
	AIInsightsAvailable bool             `json:"aiInsightsAvailable,omitempty"`
}

func (a *authAPI) session(w http.ResponseWriter, r *http.Request) {
	a.store.RenewDADGPay(r.Context(), a.auth.UserID(r.Context()))
	session, err := a.auth.Session(r.Context())
	if err != nil {
		internalError(w, r, err)
		return
	}
	response := SessionResponse{Session: session, Features: a.features}
	if session.Authenticated && session.User != nil {
		response.BillingEnabled = a.billingEnabled
		response.AIInsightsAvailable = session.User.AllowsAnalyticsInsights() && a.ai.HasAssistant()
		if a.shopLinks != (ShopLinksConfig{}) {
			response.ShopLinks = &a.shopLinks
		}
		source := "web"
		if a.auth.IsMiniAppSession(r.Context()) {
			source = "miniapp"
		}
		ctx := store.WithAnalyticsSource(r.Context(), source)
		now := time.Now()
		if err := a.store.RecordAnalyticsActivity(ctx, session.User.ID, now); err != nil {
			slog.Error("record web analytics activity", "error", err)
		}
		a.store.RecordRetentionInteraction(ctx, session.User.ID, 0, store.RetentionSessionActive, "", "", now)
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *authAPI) localLogin(w http.ResponseWriter, r *http.Request) {
	if !a.auth.LocalEnabled() {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
		return
	}
	var input struct {
		Key string `json:"key"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := a.auth.LocalLogin(r.Context(), input.Key); err != nil {
		if errors.Is(err, auth.ErrInvalidLogin) {
			sendError(w, http.StatusUnauthorized, "invalid_login", "Неверный ключ входа.", "")
		} else {
			internalError(w, r, err)
		}
		return
	}
	a.session(w, r)
}

func (a *authAPI) devLogin(w http.ResponseWriter, r *http.Request) {
	if !a.auth.DevEnabled() {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
		return
	}
	var input struct {
		TelegramID  *int64 `json:"telegramId"`
		DisplayName string `json:"displayName"`
	}
	if r.Body != http.NoBody && r.ContentLength != 0 && !decodeJSON(w, r, &input) {
		return
	}
	var telegramID int64
	if input.TelegramID != nil {
		telegramID = *input.TelegramID
		if telegramID <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите положительный Telegram ID.", "telegramId")
			return
		}
	}
	if err := a.auth.DevLogin(r.Context(), telegramID, input.DisplayName); err != nil {
		internalError(w, r, err)
		return
	}
	a.session(w, r)
}

func skipsActorWriteGate(r *http.Request) bool {
	path := r.URL.Path
	if strings.HasPrefix(path, prefix+"/cars/") {
		return true
	}
	if r.Method == http.MethodPost && (path == prefix+"/billing" || path == prefix+"/telemetry/ingest" || path == prefix+"/family/redeem" || path == prefix+"/history-transfers/accept" || path == prefix+"/onboarding/events" || path == prefix+"/transfer-offers/accept") {
		return true
	}
	if r.Method == http.MethodPut && path == prefix+"/onboarding/tour" {
		return true
	}
	if r.Method == http.MethodDelete && (strings.HasPrefix(path, prefix+"/family/invites/") ||
		strings.HasPrefix(path, prefix+"/settings/mcp-tokens/") || path == prefix+"/calendar/feed") {
		return true
	}
	return false
}

func (a *authAPI) allowRequest(w http.ResponseWriter, r *http.Request) bool {
	userID := a.auth.UserID(r.Context())
	if userID == 0 {
		return true
	}
	if r.URL.Path == prefix+"/access/recheck" || r.URL.Path == prefix+"/auth/access/refresh" || r.URL.Path == prefix+"/auth/logout" || r.URL.Path == prefix+"/auth/logout-all" {
		return true
	}
	if needsFreshLogin(r) && !a.auth.Fresh(r.Context()) {
		if a.auth.LocalEnabled() {
			sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново с помощью ключа.", "")
			return false
		}
		sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново через Telegram. В мини-приложении закройте окно и откройте его из меню бота.", "")
		return false
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead || strings.HasPrefix(r.URL.Path, prefix+"/auth/") || skipsActorWriteGate(r) {
		if gate := a.auth.Gate(); gate != nil {
			if err := gate.EnsureFresh(r.Context(), userID); err != nil {
				internalError(w, r, err)
				return false
			}
		}
		return true
	}
	if err := a.ensureWritable(r.Context(), userID); err != nil {
		handleError(w, r, err)
		return false
	}
	return true
}

func (a *authAPI) refreshAccess(w http.ResponseWriter, r *http.Request) {
	userID := a.auth.UserID(r.Context())
	if userID == 0 {
		sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите, чтобы проверить доступ.", "")
		return
	}
	gate := a.auth.Gate()
	if gate == nil {
		a.session(w, r)
		return
	}
	err := gate.Refresh(r.Context(), userID)
	if errors.Is(err, access.ErrRefreshLimited) {
		w.Header().Set("Retry-After", "10")
		sendError(w, http.StatusTooManyRequests, "access_refresh_limited", "Проверка уже выполнялась. Подождите несколько секунд и попробуйте ещё раз.", "")
		return
	}
	if errors.Is(err, access.ErrMembershipUnavailable) {
		a.authError(w, r, err)
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.session(w, r)
}

func needsFreshLogin(r *http.Request) bool {
	path := r.URL.Path
	if r.Method == http.MethodGet {
		return strings.HasSuffix(path, "/expenses/csv/export") || strings.HasSuffix(path, "/expenses/export/all") || path == prefix+"/fleet/export.csv"
	}
	if strings.HasPrefix(path, prefix+"/admin/") && r.Method != http.MethodHead {
		return true
	}
	if r.Method != http.MethodPost {
		return false
	}
	switch path {
	case prefix + "/invites", prefix + "/settings/mcp-tokens", prefix + "/history-transfers/accept", prefix + "/calendar/feed":
		return true
	}
	return strings.HasSuffix(path, "/family/invites") || strings.HasSuffix(path, "/service-book/share") ||
		strings.HasSuffix(path, "/service-book/transfer") || strings.HasSuffix(path, "/transfer-offers") || strings.HasSuffix(path, "/sto-link") ||
		strings.HasSuffix(path, "/automation-tokens") || strings.HasSuffix(path, "/inbound-email")
}

func (a *authAPI) logoutAll(w http.ResponseWriter, r *http.Request) {
	if err := a.auth.LogoutAll(r.Context()); err != nil {
		if errors.Is(err, auth.ErrInvalidLogin) {
			sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите в аккаунт.", "")
			return
		}
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *authAPI) logout(w http.ResponseWriter, r *http.Request) {
	if err := a.auth.Sessions.Destroy(r.Context()); err != nil {
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func sanitizeLaunchQuery(values url.Values) url.Values {
	launch := make(url.Values)
	if values.Get("transfer") == "1" {
		launch.Set("transfer", "1")
	}
	for _, key := range []string{"car", "tab", "item", "expense", "symptoms", "action", "bank", "month", "estimateId"} {
		if value := values.Get(key); value != "" {
			launch.Set(key, value)
		}
	}
	if ref := values.Get("notification"); retentionRef.MatchString(ref) {
		launch.Set("notification", ref)
	}
	return launch
}

func (a *authAPI) telegramLogin(w http.ResponseWriter, r *http.Request) {
	location, err := a.auth.StartTelegram(r.Context(), r.URL.Query().Get("return_to"))
	if err != nil {
		a.authError(w, r, err)
		return
	}
	values := r.URL.Query()
	launch := sanitizeLaunchQuery(values)
	if !launch.Has("transfer") && len(values["admin"]) == 1 {
		switch section := values.Get("admin"); section {
		case "users", "invites", "analytics", "ops":
			launch = url.Values{"admin": {section}}
		}
	}
	a.auth.Sessions.Put(r.Context(), "oidc.launchQuery", launch.Encode())
	http.Redirect(w, r, location, http.StatusFound)
}

func (a *authAPI) telegramCallback(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	basePath := a.auth.Sessions.GetString(r.Context(), "oidc.returnTo")
	if basePath == "" {
		basePath = "/"
	}
	launch := url.URL{Path: basePath, RawQuery: a.auth.Sessions.GetString(r.Context(), "oidc.launchQuery")}
	// Only the section saved before leaving for Telegram can choose the return page.
	if section := launch.Query().Get("admin"); section != "" {
		launch = url.URL{Path: "/admin"}
		if section != "users" {
			launch.Path += "/" + section
		}
	}
	mcpRequest := a.auth.Sessions.GetString(r.Context(), "oidc.mcp")
	err := a.auth.FinishTelegram(r.Context(), query.Get("state"), query.Get("code"), launch.Query().Get("transfer") == "1")
	switch {
	case err == nil:
		a.auth.Sessions.Remove(r.Context(), "oidc.returnTo")
		a.auth.Sessions.Remove(r.Context(), "oidc.launchQuery")
		if launch.Query().Get("mcp") == "1" && mcpRequest != "" {
			a.auth.Sessions.Put(r.Context(), "mcp.resume", mcpRequest)
			launch = url.URL{Path: authorizePath}
		}
	case errors.Is(err, store.ErrBetaClosed), errors.Is(err, access.ErrAccessRequired),
		errors.Is(err, access.ErrMembershipUnavailable), errors.Is(err, auth.ErrInvalidLogin):
		result := "invalid_login"
		switch {
		case errors.Is(err, access.ErrAccessRequired):
			result = "access_required"
		case errors.Is(err, access.ErrMembershipUnavailable):
			result = "access_unavailable"
		case errors.Is(err, store.ErrBetaClosed):
			result = "closed_beta"
		}
		values := launch.Query()
		values.Set("auth", result)
		launch.RawQuery = values.Encode()
	default:
		a.authError(w, r, err)
		return
	}
	http.Redirect(w, r, launch.String(), http.StatusFound)
}

func (a *authAPI) dadgLogin(w http.ResponseWriter, r *http.Request) {
	values := r.URL.Query()
	launch := sanitizeLaunchQuery(values)
	location, err := a.auth.StartDADG(r.Context(), values.Get("return_to"), launch.Encode(), values.Get("reauth") == "1")
	if err != nil {
		a.authError(w, r, err)
		return
	}
	http.Redirect(w, r, location, http.StatusFound)
}

func (a *authAPI) dadgLink(w http.ResponseWriter, r *http.Request) {
	if a.auth.UserID(r.Context()) <= 0 {
		sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите, чтобы привязать DADG ID.", "")
		return
	}
	returnTo := r.URL.Query().Get("return_to")
	var handoff bool
	if r.Body != nil {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBodyBytes))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст или уменьшите файл и попробуйте снова.", "")
			} else {
				sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать переданные данные. Обновите страницу и повторите действие.", "")
			}
			return
		}
		if len(bytes.TrimSpace(raw)) > 0 {
			var input struct {
				ReturnTo string `json:"returnTo"`
				Handoff  bool   `json:"handoff"`
			}
			if !decodeJSONReader(w, bytes.NewReader(raw), &input) {
				return
			}
			if strings.TrimSpace(input.ReturnTo) != "" {
				returnTo = input.ReturnTo
			}
			handoff = input.Handoff
		}
	}
	if !a.auth.FreshForDADGLink(r.Context(), handoff) {
		if a.auth.LocalEnabled() {
			sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново с помощью ключа.", "")
			return
		}
		sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново через Telegram. В мини-приложении закройте окно и откройте его из меню бота.", "")
		return
	}
	var (
		location string
		err      error
	)
	if handoff {
		origin := a.auth.DADGOrigin()
		if origin == "" {
			a.authError(w, r, auth.ErrDADGUnavailable)
			return
		}
		location, err = a.auth.StartDADGLinkHandoff(r.Context(), returnTo, origin)
	} else {
		location, err = a.auth.StartDADGLink(r.Context(), returnTo)
	}
	if err != nil {
		a.authError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		URL string `json:"url"`
	}{URL: location})
}

func (a *authAPI) dadgLinkHandoff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	location, err := a.auth.FinishDADGLinkHandoff(r.Context(), r.URL.Query().Get("token"))
	if err != nil {
		if errors.Is(err, auth.ErrDADGInvalidLogin) {
			http.Redirect(w, r, dadgAuthRedirect(a.auth.DefaultReturnTo(), "invalid_login"), http.StatusFound)
			return
		}
		a.authError(w, r, err)
		return
	}
	http.Redirect(w, r, location, http.StatusFound)
}

func dadgAuthRedirect(returnTo, result string) string {
	if result == "" {
		return returnTo
	}
	u, err := url.Parse(returnTo)
	if err != nil {
		return returnTo + "?auth=" + result
	}
	q := u.Query()
	q.Set("auth", result)
	u.RawQuery = q.Encode()
	return u.String()
}

func (a *authAPI) dadgCallback(w http.ResponseWriter, r *http.Request) {
	var result auth.DADGResult
	var err error
	if r.URL.Query().Has("link_proof") {
		result, err = a.auth.FinishDADGLinkConfirm(r.Context(), r.URL.Query())
	} else {
		result, err = a.auth.FinishDADG(r.Context(), r.URL.Query())
		if err == nil && result.LinkConfirmURL != "" {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			http.Redirect(w, r, result.LinkConfirmURL, http.StatusFound)
			return
		}
	}
	returnTo := result.ReturnTo
	if returnTo == "" {
		returnTo = "/"
	}
	switch {
	case err == nil && result.Linked:
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "dadg_linked"), http.StatusFound)
	case err == nil:
		http.Redirect(w, r, returnTo, http.StatusFound)
	case errors.Is(err, store.ErrDADGIdentityTaken):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "dadg_taken"), http.StatusFound)
	case errors.Is(err, store.ErrDADGAlreadyLinked):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "dadg_already_linked"), http.StatusFound)
	case errors.Is(err, access.ErrAccessRequired):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "access_required"), http.StatusFound)
	case errors.Is(err, store.ErrBetaClosed):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "closed_beta"), http.StatusFound)
	case errors.Is(err, auth.ErrDADGInvalidLogin):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "invalid_login"), http.StatusFound)
	default:
		a.authError(w, r, err)
	}
}

func (a *authAPI) telegramMiniApp(w http.ResponseWriter, r *http.Request) {
	var input struct {
		InitData string `json:"initData"`
		Transfer bool   `json:"transfer"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.InitData) == "" {
		sendError(w, http.StatusBadRequest, "invalid_login", "Отсутствуют данные запуска Telegram.", "initData")
		return
	}
	if err := a.auth.FinishMiniApp(r.Context(), input.InitData, input.Transfer); err != nil {
		a.authError(w, r, err)
		return
	}
	a.session(w, r)
}

func (a *authAPI) authError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrUnavailable):
		sendError(w, http.StatusServiceUnavailable, "oidc_unavailable", "Вход через Telegram сейчас недоступен. Попробуйте ещё раз через минуту.", "")
	case errors.Is(err, auth.ErrDADGUnavailable):
		sendError(w, http.StatusServiceUnavailable, "dadg_unavailable", "Вход через DADG ID сейчас недоступен. Попробуйте ещё раз через минуту.", "")
	case errors.Is(err, auth.ErrInvalidLogin), errors.Is(err, auth.ErrDADGInvalidLogin):
		sendError(w, http.StatusBadRequest, "invalid_login", "Ссылка входа устарела. Начните вход заново.", "")
	case errors.Is(err, auth.ErrMiniAppUnavailable):
		sendError(w, http.StatusServiceUnavailable, "miniapp_unavailable", "Вход из Telegram сейчас недоступен. Попробуйте ещё раз через минуту.", "")
	case errors.Is(err, auth.ErrExpiredInitData):
		sendError(w, http.StatusUnauthorized, "init_data_expired", "Данные входа Telegram устарели. Откройте приложение из меню бота заново.", "")
	case errors.Is(err, auth.ErrInvalidInitData):
		sendError(w, http.StatusUnauthorized, "invalid_init_data", "Не удалось проверить данные Telegram. Откройте приложение из меню бота заново.", "")
	case errors.Is(err, store.ErrBetaClosed):
		sendError(w, http.StatusForbidden, "closed_beta", store.BetaClosedMessage, "")
	case errors.Is(err, access.ErrAccessRequired):
		sendAccessRequired(w, a.auth.Gate())
	case errors.Is(err, access.ErrMembershipUnavailable):
		sendError(w, http.StatusServiceUnavailable, "access_unavailable", "Не удалось проверить доступ. Попробуйте ещё раз через минуту.", "")
	default:
		internalError(w, r, err)
	}
}

func sendAccessRequired(w http.ResponseWriter, gate *access.Gate) {
	tributeURL := ""
	if gate != nil {
		tributeURL = gate.TributeURL()
	}
	sendJSON(w, http.StatusForbidden, map[string]any{
		"error": map[string]string{
			"code": "access_required", "message": "Воспользуйтесь приглашением или проверьте подписку.",
			"tributeUrl": tributeURL,
		},
		"access": map[string]any{"role": "no_access", "read_only": true, "max_cars": 0, "invites_left": 0, "subscribe_url": tributeURL},
	})
}

func handleError(w http.ResponseWriter, r *http.Request, err error) {
	var validation *domain.ValidationError
	switch {
	case errors.As(err, &validation):
		sendError(w, http.StatusBadRequest, "validation_error", validation.Message, validation.Field)
	case errors.Is(err, store.ErrNotFound):
		sendError(w, http.StatusNotFound, "not_found", "Запись не найдена.", "")
	case errors.Is(err, domain.ErrAccessReadOnly):
		sendError(w, http.StatusForbidden, "READ_ONLY", "Гараж сейчас только для просмотра. Продлите подписку, чтобы снова менять данные.", "")
	case errors.Is(err, store.ErrMediaQuotaExceeded):
		sendError(w, http.StatusRequestEntityTooLarge, "media_quota_exceeded", "Достигнут лимит хранилища для этого автомобиля. Удалите лишние файлы и попробуйте снова.", "file")
	case errors.Is(err, store.ErrCarForbidden):
		sendError(w, http.StatusForbidden, "forbidden", "Эту машину может менять только владелец гаража.", "")
	case errors.Is(err, store.ErrRecordForbidden):
		sendError(w, http.StatusForbidden, "forbidden", "Можно изменять и удалять только свои записи.", "")
	case errors.Is(err, store.ErrFamilyForbidden):
		sendError(w, http.StatusForbidden, "forbidden", "Семейный доступ настраивает владелец гаража.", "")
	case errors.Is(err, store.ErrFamilyLimit):
		sendError(w, http.StatusConflict, "family_limit", "В семье уже три участника. Отзовите приглашение или исключите кого-то, чтобы пригласить ещё.", "")
	case errors.Is(err, store.ErrInviteRevoked):
		sendError(w, http.StatusConflict, "invite_revoked", "Это приглашение отозвано.", "")
	case errors.Is(err, store.ErrInviteRedeemed):
		sendError(w, http.StatusConflict, "invite_redeemed", "Приглашение уже принято.", "")
	case errors.Is(err, store.ErrInviteInvalid):
		sendError(w, http.StatusBadRequest, "invite_invalid", "Приглашение недействительно или уже использовано.", "")
	case errors.Is(err, store.ErrInvitesUnavailable):
		sendError(w, http.StatusServiceUnavailable, "invites_unavailable", "Приглашения через бота недоступны.", "")
	case errors.Is(err, store.ErrCarLimit):
		sendError(w, http.StatusForbidden, "car_limit_reached", "Достигнут лимит активных машин. Освободите место в гараже, чтобы продолжить.", "")
	case errors.Is(err, store.ErrHistoryEmpty):
		sendError(w, http.StatusConflict, "history_empty", "У машины пока нет технической истории для передачи.", "")
	case errors.Is(err, store.ErrHistoryTransferred):
		sendError(w, http.StatusConflict, "history_transferred", "Покупатель уже принял историю этой машины.", "")
	case errors.Is(err, store.ErrTransferOfferUnavailable):
		sendError(w, http.StatusConflict, "transfer_offer_unavailable", "Предложение о передаче уже недоступно. Запросите новую ссылку у владельца.", "")
	case errors.Is(err, store.ErrOnboardingClosed):
		sendError(w, http.StatusConflict, "onboarding_closed", "Настройка уже завершена или машина в архиве. Обновите страницу.", "")
	case errors.Is(err, store.ErrCarNotArchived):
		sendError(w, http.StatusConflict, "car_not_archived", "Перед удалением отправьте машину в архив.", "")
	case errors.Is(err, store.ErrCheatSheetConflict):
		sendError(w, http.StatusConflict, "cheat_sheet_conflict", "Шпаргалка была изменена в другой вкладке. Обновите данные перед сохранением.", "")
	case errors.Is(err, pilot.ErrConflict):
		sendError(w, http.StatusConflict, "pilot_conflict", "Условия заявки изменились. Обновите предложения и проверьте остатки.", "")
	case errors.Is(err, pilot.ErrFuelCheckoutConflict):
		sendError(w, http.StatusConflict, "fuel_checkout_conflict", "Заказ заправки уже завершён с другим результатом.", "")
	case errors.Is(err, pilot.ErrFuelCheckoutUnavailable):
		sendError(w, http.StatusBadGateway, "fuel_checkout_unavailable", "Провайдер заправки временно недоступен.", "")
	case errors.Is(err, store.ErrAlreadyResolved):
		sendError(w, http.StatusConflict, "already_resolved", "Проблема уже закрыта.", "")
	case errors.Is(err, store.ErrWorkOrderConflict):
		sendError(w, http.StatusConflict, "work_order_conflict", "Платёж изменился или визит уже подтверждён. Обновите данные и проверьте наряд.", "")
	case errors.Is(err, store.ErrRetrofitConflict):
		sendError(w, http.StatusConflict, "retrofit_conflict", "Проект уже изменился. Откройте свежую версию и проверьте план.", "version")
	case errors.Is(err, store.ErrRetrofitExpenseTaken):
		sendError(w, http.StatusConflict, "retrofit_expense_taken", "Один из расходов уже добавлен в другой проект. Проверьте выбранные расходы.", "expenseIds")
	case errors.Is(err, store.ErrTripSplitConflict):
		sendError(w, http.StatusConflict, "trip_split_conflict", "Изменились расходы или состав участников. Обновите расчёт.", "revision")
	case errors.Is(err, store.ErrCSVChanged):
		sendError(w, http.StatusConflict, "csv_changed", "Файл или журнал изменились с момента проверки. Проверьте таблицу ещё раз.", "token")
	case errors.Is(err, store.ErrTripConflict):
		sendError(w, http.StatusConflict, "trip_conflict", "Поездка уже начата или завершена. Обновите список поездок.", "")
	case errors.Is(err, store.ErrTemplateOccurrenceUnavailable):
		sendError(w, http.StatusConflict, "template_occurrence_unavailable", "Этот платёж уже обработан или срок ещё не наступил.", "dueDate")
	case errors.Is(err, store.ErrIdempotencyConflict):
		sendError(w, http.StatusBadRequest, "validation_error", "Ключ уже использован для другой операции.", "Idempotency-Key")
	case errors.Is(err, store.ErrInboundDraftUndoUnavailable):
		sendError(w, http.StatusConflict, "draft_undo_unavailable", "Срок отмены истёк или расход уже изменён или связан.", "")
	case errors.Is(err, store.ErrInboundDraftClosed):
		sendError(w, http.StatusConflict, "draft_closed", "Этот черновик чека уже обработан или скрыт.", "")
	case errors.Is(err, reminders.ErrUnavailable):
		sendError(w, http.StatusServiceUnavailable, "bot_unavailable", "Отправка напоминаний не настроена.", "")
	case errors.Is(err, store.ErrDTCDraftPromoted):
		sendError(w, http.StatusConflict, "dtc_draft_promoted", "Черновик уже преобразован в запись.", "")
	case errors.Is(err, store.ErrDTCDraftDismissed):
		sendError(w, http.StatusConflict, "dtc_draft_dismissed", "Черновик отклонён и не может быть преобразован.", "")
	case errors.Is(err, telemetry.ErrKeyMissing):
		sendError(w, http.StatusServiceUnavailable, "telemetry_unavailable", "Хранилище ключей телеметрии не настроено.", "")
	case errors.Is(err, telemetry.ErrCiphertextInvalid):
		sendError(w, http.StatusServiceUnavailable, "telemetry_unavailable", "Не удалось расшифровать данные подключения.", "")
	case errors.Is(err, telemetry.ErrUnconfigured):
		sendError(w, http.StatusBadRequest, "validation_error", "Подключение не настроено: укажите учётные данные.", "credentials")
	case errors.Is(err, telemetry.ErrProviderNotConfigured):
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите проверенный HTTPS-адрес моста подключения.", "credentials")
	case errors.Is(err, telemetry.ErrUnsafeEndpoint):
		sendError(w, http.StatusBadRequest, "validation_error", "Адрес подключения должен быть публичным HTTPS-адресом.", "credentials")
	case errors.Is(err, telemetry.ErrUnsupportedProvider):
		sendError(w, http.StatusBadRequest, "validation_error", "Этот провайдер телеметрии пока не поддерживает синхронизацию.", "provider")
	case errors.Is(err, telemetry.ErrFetchFailed):
		sendError(w, http.StatusBadGateway, "telemetry_unavailable", "Не удалось получить данные от провайдера телеметрии. Проверьте подключение и повторите попытку.", "")
	case errors.Is(err, telemetry.ErrInvalidResponse):
		sendError(w, http.StatusBadGateway, "telemetry_unavailable", "Провайдер телеметрии вернул некорректные данные.", "")
	default:
		internalError(w, r, err)
	}
}

func internalError(w http.ResponseWriter, r *http.Request, err error) {
	reqID := ops.RequestID(r.Context())
	route := r.Pattern
	if route == "" {
		route = ops.RouteGroup(r.URL.Path)
	}
	code := ops.ErrorCode(err, "http_5xx")
	slog.Error("request failed", "requestId", reqID, "route", route, "code", code)
	if tracker := errorTrackerFromContext(r.Context()); tracker != nil {
		_, _ = tracker.Capture(r.Context(), ops.ErrorEvent{
			Source: "server_http", Code: code, Route: route,
		})
	}
	sendError(w, http.StatusInternalServerError, "internal_error", "Не удалось выполнить действие. Попробуйте ещё раз — введённые данные сохранятся.", "")
}
