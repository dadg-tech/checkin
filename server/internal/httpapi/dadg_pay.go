package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const maxBillingLease = 5 * time.Minute

type DADGPay struct {
	renewalSlots         chan struct{}
	api, public          *url.URL
	issuer, appID, token string
	priceID, policyID    string
	reviewPriceID        string
	client               *http.Client
}

func DADGPayFromEnv(getenv func(string) string) (*DADGPay, error) {
	// A configured integration is sufficient. Preserve explicit opt-outs on older installations.
	raw := strings.TrimSpace(getenv("DADG_PAY_ENABLED"))
	if raw == "" && strings.TrimSpace(getenv("DADG_PAY_INTERNAL_URL")) == "" {
		return nil, nil
	}
	if raw != "" && raw != "1" && !strings.EqualFold(raw, "true") {
		return nil, nil
	}
	api := billingOrigin(getenv("DADG_PAY_INTERNAL_URL"))
	public := billingOrigin(getenv("DADG_PAY_PUBLIC_URL"))
	if api == nil || public == nil || public.Scheme != "https" || api.Hostname() == public.Hostname() {
		return nil, errors.New("DADG Pay requires distinct internal and public origins and public HTTPS")
	}
	if api.Scheme == "http" {
		host := api.Hostname()
		ip := net.ParseIP(host)
		private := ip != nil && (ip.IsPrivate() || ip.IsLoopback())
		service := ip == nil && !strings.Contains(host, ".")
		if !private && !service {
			return nil, errors.New("DADG Pay requires HTTPS outside a private service network")
		}
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	p := &DADGPay{
		renewalSlots: make(chan struct{}, 8),
		api:          api, public: public,
		issuer:        strings.TrimRight(strings.TrimSpace(getenv("DADG_ID_ISSUER")), "/"),
		appID:         strings.TrimSpace(getenv("DADG_PAY_APP_ID")),
		token:         strings.TrimSpace(getenv("DADG_PAY_APP_TOKEN")),
		priceID:       strings.TrimSpace(getenv("DADG_PAY_PRICE_ID")),
		reviewPriceID: strings.TrimSpace(getenv("DADG_PAY_REVIEW_PRICE_ID")),
		policyID:      strings.TrimSpace(getenv("DADG_PAY_TRIAL_POLICY_ID")),
		client: &http.Client{
			Timeout:       4 * time.Second,
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if p.reviewPriceID == "" {
		p.reviewPriceID = "checkin.review.rub.v1"
	}
	if p.issuer == "" || p.appID == "" || p.token == "" ||
		strings.TrimSpace(getenv("DADG_ID_REDIRECT_URL")) == "" {
		return nil, errors.New("DADG Pay requires DADG ID configuration, DADG_PAY_APP_ID and DADG_PAY_APP_TOKEN")
	}
	if p.appID != strings.TrimSpace(getenv("DADG_ID_CLIENT_ID")) {
		return nil, errors.New("DADG_PAY_APP_ID must match DADG_ID_CLIENT_ID")
	}
	return p, nil
}

func (p *DADGPay) ConfigureStore(db *store.Store) {
	if p != nil {
		db.ConfigureDADGPay(p.issuer, func(ctx context.Context, userID domain.UserID) {
			select {
			case p.renewalSlots <- struct{}{}:
				defer func() { <-p.renewalSlots }()
			default:
				return
			}
			link, err := db.ClaimDADGPayRenewal(ctx, userID, p.issuer, time.Now())
			if err == nil && link.ID != "" {
				_, _ = p.refresh(ctx, db, userID, link)
			}
		})
	}
}

func billingOrigin(raw string) *url.URL {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
		u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery || (u.EscapedPath() != "" && u.EscapedPath() != "/") {
		return nil
	}
	u.Path = ""
	return u
}

type billingEntitlements struct {
	ValidUntil     time.Time `json:"validUntil"`
	MaxCars        int       `json:"maxCars"`
	ReportInsights bool      `json:"reportInsights"`
}

func (state *billingStatus) applyRights(link store.BillingLink) {
	state.PremiumUntil = link.PremiumUntil()
	state.Entitlements = nil
	if time.Now().Before(link.ValidUntil) && (link.MaxCars > 0 || link.Analytics) {
		state.Entitlements = &billingEntitlements{
			ValidUntil: link.ValidUntil, MaxCars: link.MaxCars, ReportInsights: link.Analytics,
		}
	}
}

type billingStatus struct {
	ManageURL       string               `json:"manageUrl,omitempty"`
	Offers          []billingOffer       `json:"offers,omitempty"`
	TrialDuration   *payDuration         `json:"trialDuration,omitempty"`
	Entitlements    *billingEntitlements `json:"entitlements,omitempty"`
	CheckoutScope   string               `json:"checkoutScope,omitempty"`
	CheckoutSettled bool                 `json:"checkoutSettled,omitempty"`
	Linked          bool                 `json:"linked"`
	PremiumUntil    *time.Time           `json:"premiumUntil,omitempty"`
	ConnectURL      string               `json:"connectUrl,omitempty"`
	CanCheckout     bool                 `json:"canCheckout,omitempty"`
	CanStartTrial   bool                 `json:"canStartTrial,omitempty"`
	CheckoutURL     string               `json:"checkoutUrl,omitempty"`
	CheckoutPending bool                 `json:"checkoutPending,omitempty"`
}

type paySnapshot struct {
	ProductID    string          `json:"product_id"`
	LinkID       string          `json:"link_id"`
	Generation   int64           `json:"generation"`
	Revision     *int64          `json:"revision"`
	Features     json.RawMessage `json:"features"`
	NextChangeAt json.RawMessage `json:"next_change_at"`
	CacheUntil   time.Time       `json:"cache_until"`
}

func (p *DADGPay) request(ctx context.Context, method, path, key string, input, output any) (int, error) {
	var body io.Reader
	if input != nil {
		payload, err := json.Marshal(input)
		if err != nil {
			return 0, err
		}
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.api.String()+path, body)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+p.token)
	req.Header.Set("X-App-ID", p.appID)
	req.Header.Set("Accept", "application/json")
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	response, err := p.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || output == nil {
		return response.StatusCode, nil
	}
	decoder := json.NewDecoder(io.LimitReader(response.Body, 1<<20))
	if err := decoder.Decode(output); err != nil {
		return 0, err
	}
	if err := decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return 0, errors.New("invalid Pay response")
	}
	return response.StatusCode, nil
}

type billingStore interface {
	RenewDADGPay(context.Context, domain.UserID)
	DADGPayLink(context.Context, domain.UserID, string) (store.BillingLink, error)
	SaveDADGPaySnapshot(context.Context, domain.UserID, string, store.BillingLink, time.Time, store.BillingRights, *int64) error
}

func (p *DADGPay) refresh(ctx context.Context, db billingStore, userID domain.UserID, link store.BillingLink) (int, error) {
	observedAt := time.Now()
	path := "/internal/v1/bindings/" + url.PathEscape(link.ID) + "/entitlements?generation=" + strconv.FormatInt(link.Generation, 10)
	var snapshot paySnapshot
	status, err := p.request(ctx, http.MethodGet, path, "", nil, &snapshot)
	if err != nil {
		return 0, err
	}
	if status == http.StatusNotFound || status == http.StatusConflict || status == http.StatusForbidden || status == http.StatusUnauthorized {
		return status, db.SaveDADGPaySnapshot(ctx, userID, p.issuer, link, observedAt, store.BillingRights{}, nil)
	}
	if status != http.StatusOK {
		return status, nil
	}
	if snapshot.ProductID != "checkin" || snapshot.LinkID != link.ID || snapshot.Generation != link.Generation ||
		snapshot.Revision == nil || *snapshot.Revision < 0 || snapshot.CacheUntil.IsZero() {
		return 0, errors.New("invalid Pay snapshot identity or lease")
	}
	var nextChange *time.Time
	if err := json.Unmarshal(snapshot.NextChangeAt, &nextChange); err != nil {
		return 0, errors.New("invalid Pay snapshot change time")
	}
	var features map[string]json.RawMessage
	if err := json.Unmarshal(snapshot.Features, &features); err != nil || features == nil {
		return 0, errors.New("invalid Pay snapshot features")
	}
	rights := store.BillingRights{
		ValidUntil: snapshot.CacheUntil,
		Premium:    bytes.Equal(features["checkin.premium"], []byte("true")),
		Analytics:  bytes.Equal(features["checkin.analytics"], []byte("true")),
	}
	if raw := features["checkin.max_cars"]; bytes.Equal(raw, []byte("5")) {
		rights.MaxCars = domain.ClubCarLimit
	}
	if nextChange != nil && nextChange.Before(rights.ValidUntil) {
		rights.ValidUntil = *nextChange
	}
	if cap := observedAt.Add(maxBillingLease); cap.Before(rights.ValidUntil) {
		rights.ValidUntil = cap
	}
	return status, db.SaveDADGPaySnapshot(ctx, userID, p.issuer, link, observedAt, rights, snapshot.Revision)
}

func (a *API) billing(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	p := a.dadgPay
	if p == nil {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
		return
	}
	ctx := r.Context()
	userID := a.authAPI.auth.UserID(ctx)
	if r.Method != http.MethodPost {
		a.billingStore.RenewDADGPay(ctx, userID)
	}
	link, err := a.billingStore.DADGPayLink(ctx, userID, p.issuer)
	if err != nil {
		internalError(w, r, err)
		return
	}
	miniApp := a.authAPI.auth.IsMiniAppSession(ctx)
	state := billingStatus{Linked: link.ID != ""}
	state.applyRights(link)
	if state.Linked && !miniApp {
		state.ManageURL = p.public.String()
	}
	if state.Linked && !miniApp && p.priceID != "" {
		state.CheckoutScope = p.checkoutScope(userID, link, p.priceID)
		state.CanCheckout = time.Now().Before(link.ValidUntil)
	}
	if r.Method != http.MethodPost || !state.Linked {
		sendJSON(w, http.StatusOK, state)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var input struct {
		Action        string       `json:"action"`
		CheckoutScope string       `json:"checkoutScope"`
		PriceKopecks  *int64       `json:"priceKopecks"`
		Duration      *payDuration `json:"duration"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	key := r.Header.Get("Idempotency-Key")
	switch input.Action {
	case "refresh":
	case "checkout", "trial":
		if miniApp {
			sendError(w, http.StatusForbidden, "billing_web_only", "Оплата и пробный период доступны в браузере.", "")
			return
		}
		if (input.Action == "checkout" && p.priceID == "") || (input.Action == "trial" && p.policyID == "") ||
			key == "" || len(key) > 64 || strings.ContainsAny(key, " \t,") {
			sendError(w, http.StatusBadRequest, "billing_invalid_action", "Не удалось выполнить действие в DADG Pay.", "")
			return
		}
	default:
		sendError(w, http.StatusBadRequest, "billing_invalid_action", "Не удалось выполнить действие в DADG Pay.", "")
		return
	}
	var selected string
	if !miniApp && (p.priceID != "" || p.policyID != "") {
		catalog, err := p.payCatalog(ctx)
		if err != nil && input.Action != "refresh" {
			billingUnavailable(w)
			return
		}
		state.Offers, state.TrialDuration = p.subscriptionOffers(catalog, userID, link)
		for _, offer := range state.Offers {
			if offer.CheckoutScope == input.CheckoutScope &&
				(input.PriceKopecks == nil || *input.PriceKopecks == offer.PriceKopecks) &&
				(input.Duration == nil || *input.Duration == offer.Duration) {
				selected = offer.priceID
				break
			}
		}
	}
	if input.Action == "checkout" && selected == "" ||
		input.Action == "trial" && (state.TrialDuration == nil || input.Duration != nil && *input.Duration != *state.TrialDuration) {
		sendError(w, http.StatusConflict, "billing_checkout_scope_changed", "Параметры оплаты изменились. Обновите доступ.", "")
		return
	}
	status, err := p.refresh(ctx, a.billingStore, userID, link)
	if err != nil || (status != http.StatusOK && status != http.StatusNotFound && status != http.StatusConflict) {
		billingUnavailable(w)
		return
	}
	current, err := a.billingStore.DADGPayLink(ctx, userID, p.issuer)
	if err != nil {
		internalError(w, r, err)
		return
	}
	if current.ID != link.ID || current.Generation != link.Generation {
		sendError(w, http.StatusConflict, "billing_link_changed", "Привязка изменилась. Обновите страницу.", "")
		return
	}
	state.applyRights(current)
	if status != http.StatusOK {
		state.CanCheckout = false
		state.Offers, state.TrialDuration = nil, nil
		if !miniApp {
			connect := p.public.ResolveReference(&url.URL{Path: "/connect"})
			connect.RawQuery = url.Values{
				"app_id": {p.appID}, "link_id": {link.ID}, "generation": {strconv.FormatInt(link.Generation, 10)},
			}.Encode()
			state.ConnectURL = connect.String()
		}
		sendJSON(w, http.StatusOK, state)
		return
	}
	if !miniApp {
		state.CanCheckout = len(state.Offers) > 0
		state.CanStartTrial = input.Action == "refresh" && state.TrialDuration != nil
		if !a.billingWeb(w, r, p, &state, link, input.Action, key, selected) {
			return
		}
	}
	sendJSON(w, http.StatusOK, state)
}

func (p *DADGPay) checkoutScope(userID domain.UserID, link store.BillingLink, priceID string) string {
	key, _ := json.Marshal([]any{userID, p.issuer, link.ID, link.Generation, p.appID, "checkin", priceID})
	digest := sha256.Sum256(key)
	return hex.EncodeToString(digest[:])
}

func billingUnavailable(w http.ResponseWriter) {
	sendError(w, http.StatusBadGateway, "billing_unavailable", "DADG Pay временно недоступен. Попробуйте позже.", "")
}

func (a *API) billingWeb(w http.ResponseWriter, r *http.Request, p *DADGPay, state *billingStatus, link store.BillingLink, action, key, selected string) bool {
	ctx := r.Context()
	generation := strconv.FormatInt(link.Generation, 10)
	path := "/internal/v1/bindings/" + url.PathEscape(link.ID)
	switch action {
	case "refresh":
		if !state.CanStartTrial {
			break
		}
		var eligibility struct {
			Eligible *bool `json:"eligible"`
		}
		query := url.Values{"generation": {generation}, "policy_id": {p.policyID}}
		status, err := p.request(ctx, http.MethodGet, path+"/trial-eligibility?"+query.Encode(), "", nil, &eligibility)
		state.CanStartTrial = err == nil && status == http.StatusOK && eligibility.Eligible != nil && *eligibility.Eligible
	case "trial":
		input := struct {
			PolicyID   string `json:"policy_id"`
			Generation int64  `json:"link_generation"`
		}{p.policyID, link.Generation}
		status, err := p.request(ctx, http.MethodPost, path+"/trials", key, input, nil)
		if !billingWriteOK(w, status, err) {
			return false
		}
		state.CanStartTrial = false
		return a.refreshAfterBillingWrite(w, r, p, state, link)
	case "checkout":
		input := struct {
			PriceID    string `json:"price_id"`
			LinkID     string `json:"link_id"`
			Generation int64  `json:"link_generation"`
		}{selected, link.ID, link.Generation}
		var payment struct {
			Status string `json:"status"`
			URL    string `json:"confirmation_url"`
		}
		status, err := p.request(ctx, http.MethodPost, "/internal/v1/checkouts", key, input, &payment)
		if !billingWriteOK(w, status, err) {
			return false
		}
		if payment.Status == "succeeded" {
			state.CheckoutSettled = true
			state.CanStartTrial = false
			return a.refreshAfterBillingWrite(w, r, p, state, link)
		}
		if payment.Status == "canceled" {
			sendError(w, http.StatusConflict, "billing_checkout_canceled", "Оплата отменена. Попробуйте ещё раз.", "")
			return false
		}
		if (payment.Status == "creating" || payment.Status == "pending") && payment.URL == "" {
			state.CheckoutPending = true
			break
		}
		u := publicHTTPSURL(payment.URL)
		if payment.Status != "pending" || u == nil {
			billingUnavailable(w)
			return false
		}
		state.CheckoutURL = u.String()
	}
	return true
}

func (a *API) refreshAfterBillingWrite(w http.ResponseWriter, r *http.Request, p *DADGPay, state *billingStatus, link store.BillingLink) bool {
	ctx := r.Context()
	userID := a.authAPI.auth.UserID(ctx)
	status, err := p.refresh(ctx, a.billingStore, userID, link)
	if err != nil || status != http.StatusOK {
		billingUnavailable(w)
		return false
	}
	current, err := a.billingStore.DADGPayLink(ctx, userID, p.issuer)
	if err != nil {
		internalError(w, r, err)
		return false
	}
	if current.ID != link.ID || current.Generation != link.Generation {
		sendError(w, http.StatusConflict, "billing_link_changed", "Привязка изменилась. Обновите страницу.", "")
		return false
	}
	state.applyRights(current)
	return true
}

func billingWriteOK(w http.ResponseWriter, status int, err error) bool {
	if err == nil && status == http.StatusOK {
		return true
	}
	if err == nil && (status == http.StatusConflict || status == http.StatusUnprocessableEntity) {
		sendError(w, http.StatusConflict, "billing_action_unavailable", "Это действие сейчас недоступно в DADG Pay.", "")
		return false
	}
	billingUnavailable(w)
	return false
}
