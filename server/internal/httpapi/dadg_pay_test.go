package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"

	initdata "github.com/telegram-mini-apps/init-data-golang"
)

const payIssuer = "https://identity.example"
const billingPath = "/api/v1/billing"

type billingView struct {
	ManageURL string `json:"manageUrl"`
	Offers    []struct {
		CheckoutScope string `json:"checkoutScope"`
		PriceKopecks  int64  `json:"priceKopecks"`
		Duration      struct {
			Unit  string
			Count int
		} `json:"duration"`
	} `json:"offers"`
	TrialDuration *struct {
		Unit  string
		Count int
	} `json:"trialDuration"`
	Entitlements *struct {
		MaxCars        int       `json:"maxCars"`
		ReportInsights bool      `json:"reportInsights"`
		ValidUntil     time.Time `json:"validUntil"`
	} `json:"entitlements"`
	Linked          bool      `json:"linked"`
	PremiumUntil    time.Time `json:"premiumUntil"`
	ConnectURL      string    `json:"connectUrl"`
	CanCheckout     bool      `json:"canCheckout"`
	CanStartTrial   bool      `json:"canStartTrial"`
	CheckoutURL     string    `json:"checkoutUrl"`
	CheckoutPending bool      `json:"checkoutPending"`
	CheckoutScope   string    `json:"checkoutScope"`
	CheckoutSettled bool      `json:"checkoutSettled"`
}

func payGarage(t *testing.T, pay http.HandlerFunc) fixture {
	t.Helper()
	return payGarageWithCatalog(t, pay, nil)
}

func payGarageWithCatalog(t *testing.T, pay, catalog http.HandlerFunc) fixture {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-App-ID") != mockDADGClientID || r.Header.Get("Authorization") != "Bearer test-app-key" {
			t.Errorf("Pay request lacks application credentials")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/api/v1/catalog" && r.Method == "GET" {
			if catalog != nil {
				catalog(w, r)
				return
			}
			_, _ = w.Write([]byte(`{
                "checkout_enabled":true,
                "plans":[{"id":"pro","app_id":"checkin","features":{"checkin.premium":true,"checkin.max_cars":5,"checkin.analytics":true}}],
                "prices":[
                    {"id":"price-365","plan_version_id":"pro","currency":"RUB","amount":230000,"duration":{"kind":"calendar","unit":"year","count":1}},
                    {"id":"price-30","plan_version_id":"pro","currency":"RUB","amount":21000,"duration":{"kind":"fixed","unit":"day","count":30}},
                    {"id":"price-review","plan_version_id":"reviews","currency":"RUB","amount":100,"duration":{"kind":"fixed","unit":"day","count":30}},
                    {"id":"unusable","plan_version_id":"pro","currency":"RUB","amount":0,"duration":{"kind":"calendar","unit":"month","count":1}}
                ],
                "trial_policies":[{"id":"trial-30","plan_version_id":"pro","duration":{"kind":"fixed","unit":"day","count":30}}]
            }`))
			return
		}
		pay(w, r)
	}))
	t.Cleanup(upstream.Close)
	p, err := httpapi.DADGPayFromEnv(func(key string) string {
		return map[string]string{
			"DADG_PAY_ENABLED": "1", "DADG_PAY_INTERNAL_URL": upstream.URL,
			"DADG_PAY_PUBLIC_URL": "https://pay.example", "DADG_PAY_APP_ID": mockDADGClientID,
			"DADG_PAY_APP_TOKEN": "test-app-key", "DADG_PAY_PRICE_ID": "price-30",
			"DADG_PAY_TRIAL_POLICY_ID": "trial-30", "DADG_ID_ISSUER": payIssuer,
			"DADG_ID_CLIENT_ID": mockDADGClientID, "DADG_ID_REDIRECT_URL": mockDADGCallback,
		}[key]
	})
	if err != nil {
		t.Fatal(err)
	}
	garage := openGarageWithConfig(t, auth.Config{
		DevBypass: true, OwnerTelegramID: ownerID, BotToken: testBotToken,
		DADGIssuer: payIssuer, DADGClientID: mockDADGClientID, DADGRedirectURL: mockDADGCallback,
	}, httpapi.Config{DataDir: t.TempDir(), DADGPay: p})
	p.ConfigureStore(garage.db)
	return garage
}

func TestDADGPayBindingSnapshot(t *testing.T) {
	t.Parallel()
	var phase atomic.Int32
	boundary := time.Now().UTC().Add(20 * time.Second)
	var relink func() error
	garage := payGarage(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/v1/bindings/link-new/entitlements" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.URL.Path == "/internal/v1/bindings/link-old/trial-eligibility" {
			_, _ = w.Write([]byte(`{"eligible":false}`))
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != "/internal/v1/bindings/link-old/entitlements" ||
			r.URL.Query().Get("generation") != "3" {
			t.Errorf("unexpected Pay request %s %s", r.Method, r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		revision, premium, product := 8, true, "checkin"
		switch phase.Load() {
		case 0:
			w.WriteHeader(http.StatusNotFound)
			return
		case 2:
			revision, premium = 9, false
		case 3:
			revision = 8
		case 4:
			product = "another-app"
		case 5:
			revision = 10
			if err := relink(); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"link_id": "link-old", "generation": 3, "product_id": product,
			"revision": revision, "features": map[string]bool{"checkin.premium": premium},
			"next_change_at": boundary, "cache_until": time.Now().Add(time.Hour),
		})
	})
	api := garage.handler
	cookie := devLoginAs(t, api, ownerID)
	user := response[auth.Session](t, request(api, "GET", "/api/v1/me", "", cookie), http.StatusOK).User
	if err := garage.db.LinkDADGIdentity(t.Context(), user.ID, payIssuer, "subject"); err != nil {
		t.Fatal(err)
	}
	refresh := func() *httptest.ResponseRecorder {
		return request(api, "POST", billingPath, `{"action":"refresh"}`, cookie)
	}
	if state := response[billingView](t, refresh(), http.StatusOK); state.Linked {
		t.Fatalf("sign-in identity without an app link counted as verified: %+v", state)
	}
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), user.ID, payIssuer, "subject", "link-old", 3); err != nil {
		t.Fatal(err)
	}
	relink = func() error {
		return garage.db.UpdateDADGLinkMetadata(t.Context(), payIssuer, "subject", "link-new", 4)
	}
	state := response[billingView](t, refresh(), http.StatusOK)
	if !state.Linked || state.ConnectURL != "https://pay.example/connect?app_id=checkin-web&generation=3&link_id=link-old" || state.CanCheckout {
		t.Fatalf("expected an unbound link to require explicit Pay confirmation: %+v", state)
	}
	phase.Store(1)
	state = response[billingView](t, refresh(), http.StatusOK)
	if state.Entitlements != nil || !state.PremiumUntil.Equal(boundary) || !state.CanCheckout || state.CanStartTrial {
		t.Fatalf("wrong Premium boundary or checkout options: %+v", state)
	}
	other := devLoginAs(t, api, ownerID+1)
	if view := response[billingView](t, request(api, "GET", billingPath, "", other), http.StatusOK); !view.PremiumUntil.IsZero() {
		t.Fatal("Premium leaked to a different account")
	}
	phase.Store(2)
	if view := response[billingView](t, refresh(), http.StatusOK); !view.PremiumUntil.IsZero() {
		t.Fatal("higher revision failed to revoke Premium")
	}
	phase.Store(3)
	if view := response[billingView](t, refresh(), http.StatusOK); !view.PremiumUntil.IsZero() {
		t.Fatal("stale revision restored Premium")
	}
	phase.Store(4)
	requireErrorCode(t, refresh(), http.StatusBadGateway, "billing_unavailable", "")
	phase.Store(5)
	requireErrorCode(t, refresh(), http.StatusConflict, "billing_link_changed", "")
	if view := response[billingView](t, request(api, "GET", billingPath, "", cookie), http.StatusOK); !view.PremiumUntil.IsZero() {
		t.Fatal("in-flight snapshot for an old generation granted Premium after relink")
	}
	after := response[auth.Session](t, request(api, "GET", "/api/v1/me", "", cookie), http.StatusOK)
	if after.User.ID != user.ID || after.User.Access.Tier != user.Access.Tier || !after.IsAdmin {
		t.Fatal("billing changed garage account, admission tier or ownership")
	}
}

func TestDADGPayBrowserActions(t *testing.T) {
	t.Parallel()
	var trial atomic.Bool
	var checkoutStatus atomic.Int32
	garage := payGarage(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/internal/v1/bindings/link/trial-eligibility":
			if r.URL.Query().Get("policy_id") != "trial-30" || r.URL.Query().Get("generation") != "1" {
				t.Errorf("unexpected trial eligibility query: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"eligible":true}`))
		case "/internal/v1/bindings/link/trials", "/internal/v1/checkouts":
			if r.Method != http.MethodPost || r.Header.Get("Idempotency-Key") != "retry-key" {
				t.Errorf("Pay write missing method or idempotency key")
			}
			var payload struct {
				Generation int64  `json:"link_generation"`
				LinkID     string `json:"link_id"`
				PriceID    string `json:"price_id"`
				PolicyID   string `json:"policy_id"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.Generation != 1 {
				t.Errorf("wrong Pay write generation: %+v, %v", payload, err)
			}
			if r.URL.Path == "/internal/v1/checkouts" {
				expectedPrice := "price-30"
				if checkoutStatus.Load() == 4 {
					expectedPrice = "price-365"
				}
				if payload.LinkID != "link" || payload.PriceID != expectedPrice {
					t.Errorf("wrong product checkout: %+v", payload)
				}
				switch checkoutStatus.Load() {
				case 1:
					_, _ = w.Write([]byte(`{"status":"creating"}`))
				case 2:
					trial.Store(true)
					_, _ = w.Write([]byte(`{"status":"succeeded"}`))
				case 3:
					_, _ = w.Write([]byte(`{"status":"canceled"}`))
				default:
					_, _ = w.Write([]byte(`{"status":"pending","confirmation_url":"https://payments.example/confirm"}`))
				}
			} else {
				if payload.PolicyID != "trial-30" {
					t.Errorf("wrong trial policy: %+v", payload)
				}
				trial.Store(true)
				_, _ = w.Write([]byte(`{}`))
			}
		case "/internal/v1/bindings/link/entitlements":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"link_id": "link", "generation": 1, "product_id": "checkin", "revision": 1,
				"features": map[string]bool{"checkin.premium": trial.Load()}, "next_change_at": nil,
				"cache_until": time.Now().Add(time.Hour),
			})
		default:
			t.Errorf("unexpected Pay route: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	api := garage.handler
	browser := devLoginAs(t, api, ownerID)
	user := response[auth.Session](t, request(api, "GET", "/api/v1/me", "", browser), http.StatusOK).User
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), user.ID, payIssuer, "subject", "link", 1); err != nil {
		t.Fatal(err)
	}
	launch := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID, FirstName: "Owner"})
	login := miniAppRequest(t, api, launch, nil)
	requireStatus(t, login, http.StatusOK)
	mini := login.Result().Cookies()[0]
	for _, action := range []string{"checkout", "trial"} {
		w := request(api, "POST", billingPath, `{"action":"`+action+`"}`, mini, "Idempotency-Key", "retry-key")
		requireErrorCode(t, w, http.StatusForbidden, "billing_web_only", "")
	}
	miniView := response[billingView](t, request(api, "POST", billingPath, `{"action":"refresh"}`, mini), http.StatusOK)
	if miniView.CanCheckout || miniView.CanStartTrial || miniView.ConnectURL != "" || miniView.ManageURL != "" || len(miniView.Offers) > 0 || miniView.TrialDuration != nil {
		t.Fatalf("Mini App saw external billing actions: %+v", miniView)
	}
	requireErrorCode(t, request(api, "POST", billingPath, `{"action":"checkout"}`, browser), 400, "billing_invalid_action", "")
	requireErrorCode(t, request(api, "POST", billingPath, `{"action":"checkout"}`, browser, "Sec-Fetch-Site", "cross-site"), 403, "forbidden_origin", "")
	eligibility := response[billingView](t, request(api, "POST", billingPath, `{"action":"refresh"}`, browser), http.StatusOK)
	if !eligibility.CanStartTrial || !eligibility.CanCheckout {
		t.Fatalf("browser did not see configured billing actions: %+v", eligibility)
	}
	if eligibility.ManageURL != "https://pay.example" || eligibility.TrialDuration == nil || eligibility.TrialDuration.Count != 30 ||
		len(eligibility.Offers) != 2 || eligibility.Offers[0].PriceKopecks != 21000 ||
		eligibility.Offers[0].CheckoutScope != eligibility.CheckoutScope || eligibility.Offers[1].Duration.Unit != "year" ||
		eligibility.Offers[1].PriceKopecks != 230000 || eligibility.Offers[1].CheckoutScope == eligibility.CheckoutScope {
		t.Fatalf("wrong commercial catalog: %+v", eligibility)
	}
	annual := eligibility.Offers[1].CheckoutScope
	sendAnnual := func(amount string) *httptest.ResponseRecorder {
		return request(api, "POST", billingPath, `{"action":"checkout","checkoutScope":"`+annual+`","priceKopecks":`+amount+`,"duration":{"kind":"calendar","unit":"year","count":1}}`, browser, "Idempotency-Key", "retry-key")
	}
	requireErrorCode(t, sendAnnual("21000"), 409, "billing_checkout_scope_changed", "")
	requireErrorCode(t, request(api, "POST", billingPath, `{"action":"trial","duration":{"kind":"fixed","unit":"day","count":45}}`, browser, "Idempotency-Key", "retry-key"), 409, "billing_checkout_scope_changed", "")
	checkoutStatus.Store(4)
	if annualCheckout := response[billingView](t, sendAnnual("230000"), 200); annualCheckout.CheckoutURL == "" {
		t.Fatal("annual checkout missing")
	}
	checkoutStatus.Store(0)
	body := `{"action":"checkout","checkoutScope":"` + eligibility.CheckoutScope + `"}`
	sendCheckout := func(cookie *http.Cookie) *httptest.ResponseRecorder {
		return request(api, "POST", billingPath, body, cookie, "Idempotency-Key", "retry-key")
	}
	other := loginAs(t, api, ownerID+42)
	otherID := response[auth.Session](t, request(api, "GET", "/api/v1/me", "", other), http.StatusOK).User.ID
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), otherID, payIssuer, "other", "link", 1); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, sendCheckout(other), 409, "billing_checkout_scope_changed", "")
	checkout := response[billingView](t, sendCheckout(browser), http.StatusOK)
	if checkout.CheckoutURL != "https://payments.example/confirm" || !checkout.PremiumUntil.IsZero() {
		t.Fatalf("checkout granted access before payment or returned a wrong URL: %+v", checkout)
	}
	activated := response[billingView](t, request(api, "POST", billingPath, `{"action":"trial"}`, browser, "Idempotency-Key", "retry-key"), http.StatusOK)
	if !activated.PremiumUntil.After(time.Now()) || activated.PremiumUntil.After(time.Now().Add(5*time.Minute)) {
		t.Fatalf("successful trial did not receive a bounded lease: %+v", activated)
	}
	checkoutStatus.Store(1)
	creating := response[billingView](t, sendCheckout(browser), http.StatusOK)
	if !creating.CheckoutPending {
		t.Fatalf("checkout was not reported as creating: %+v", creating)
	}
	checkoutStatus.Store(2)
	trial.Store(false)
	paid := response[billingView](t, sendCheckout(browser), http.StatusOK)
	if paid.PremiumUntil.IsZero() || paid.CheckoutURL != "" || !paid.CheckoutSettled {
		t.Fatalf("successful checkout did not refresh locally: %+v", paid)
	}
	checkoutStatus.Store(3)
	requireErrorCode(t, sendCheckout(browser), 409, "billing_checkout_canceled", "")

}

func TestDADGPayDisabled(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	requireErrorCode(t, request(api, "GET", billingPath, "", cookie), http.StatusNotFound, "not_found", "")
}

func TestDADGPayQuotaAndConcurrentRevocation(t *testing.T) {
	t.Parallel()
	var phase atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	garage := payGarage(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/v1/bindings/quota/trial-eligibility" {
			_, _ = w.Write([]byte(`{"eligible":false}`))
			return
		}
		revision := 1
		features := map[string]any{"checkin.premium": true, "checkin.max_cars": 5, "checkin.analytics": true}
		switch phase.Load() {
		case 1:
			close(started)
			<-release
			revision, features = 2, map[string]any{}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"link_id": "quota", "generation": 1, "product_id": "checkin",
			"revision": revision, "features": features, "next_change_at": nil,
			"cache_until": time.Now().Add(time.Minute),
		})
	})
	api := garage.handler
	guest := loginAs(t, api, ownerID+7)
	session := func() auth.Session {
		return response[auth.Session](t, request(api, "GET", "/api/v1/me", "", guest), http.StatusOK)
	}
	user := session().User
	requireErrorCode(t, request(api, "POST", carsPath, `{"name":"Test car"}`, guest), 403, "car_limit_reached", "")
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), user.ID, payIssuer, "guest", "quota", 1); err != nil {
		t.Fatal(err)
	}
	create := func() *httptest.ResponseRecorder {
		return request(api, "POST", carsPath, `{"name":"Test car"}`, guest)
	}
	refresh := func() *httptest.ResponseRecorder {
		return request(api, "POST", billingPath, `{"action":"refresh"}`, guest)
	}
	rights := response[billingView](t, refresh(), 200)
	if rights.Entitlements == nil || rights.Entitlements.MaxCars != 5 || !rights.Entitlements.ReportInsights ||
		!rights.Entitlements.ValidUntil.Equal(rights.PremiumUntil) {
		t.Fatalf("wrong paid entitlements: %+v", rights.Entitlements)
	}
	if current := session(); current.User.CarLimit != 5 || current.Access.Status != domain.AccessInvitedGuest {
		t.Fatalf("paid limit or admission mismatch: %+v", current)
	}
	paid, err := garage.db.User(t.Context(), user.ID)
	if err != nil || !paid.AllowsAnalyticsInsights() {
		t.Fatalf("paid analytics unavailable: %v", err)
	}
	for range 4 {
		requireStatus(t, create(), 201)
	}
	requireErrorCode(t, create(), 403, "car_limit_reached", "")
	phase.Store(1)
	revoked := make(chan *httptest.ResponseRecorder, 1)
	go func() { revoked <- refresh() }()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("revocation request did not start")
	}
	phase.Store(2)
	requireStatus(t, refresh(), 200)
	close(release)
	if revokedView := response[billingView](t, <-revoked, 200); revokedView.Entitlements != nil {
		t.Fatalf("revoked entitlements remain: %+v", revokedView.Entitlements)
	}
	if current := session(); current.User.CarLimit != 1 || len(current.Cars) != 5 {
		t.Fatalf("late higher revision did not revoke quota or hid existing cars: %+v", current)
	}
	requireErrorCode(t, create(), 403, "car_limit_reached", "")
	free, err := garage.db.User(t.Context(), user.ID)
	if err != nil || free.AllowsAnalyticsInsights() {
		t.Fatalf("revoked analytics remained active: %v", err)
	}
}

func TestDADGPayRejectsDifferentIdentityApp(t *testing.T) {
	t.Parallel()
	_, err := httpapi.DADGPayFromEnv(func(key string) string {
		return map[string]string{
			"DADG_PAY_ENABLED": "1", "DADG_PAY_INTERNAL_URL": "http://dadg-pay:8080",
			"DADG_PAY_PUBLIC_URL": "https://pay.example", "DADG_PAY_APP_ID": "other-app",
			"DADG_PAY_APP_TOKEN": "test-app-key", "DADG_ID_ISSUER": payIssuer,
			"DADG_ID_CLIENT_ID": mockDADGClientID, "DADG_ID_REDIRECT_URL": mockDADGCallback,
		}[key]
	})
	if err == nil || err.Error() != "DADG_PAY_APP_ID must match DADG_ID_CLIENT_ID" {
		t.Fatalf("expected mismatched app IDs to be rejected: %v", err)
	}
}

func TestDADGPayRenewsBeforeSessionAndGarageAdmission(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	var offline atomic.Bool
	garage := payGarage(t, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if offline.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"link_id": "renew", "generation": 1, "product_id": "checkin", "revision": 1,
			"features":       map[string]any{"checkin.premium": true, "checkin.max_cars": 5},
			"next_change_at": nil, "cache_until": time.Now().Add(time.Minute),
		})
	})
	api := garage.handler
	guest := loginAs(t, api, ownerID+11)
	session := func() auth.Session {
		return response[auth.Session](t, request(api, "GET", "/api/v1/me", "", guest), http.StatusOK)
	}
	user := session().User
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), user.ID, payIssuer, "renewing", "renew", 1); err != nil {
		t.Fatal(err)
	}
	if current := session(); current.User.CarLimit != 5 || requests.Load() != 1 {
		t.Fatalf("session did not renew automatically: quota=%d, calls=%d", current.User.CarLimit, requests.Load())
	}
	if state := response[billingView](t, request(api, "GET", billingPath, "", guest), http.StatusOK); state.PremiumUntil.After(time.Now().Add(time.Minute)) {
		t.Fatal("local lease exceeded Pay cache_until")
	}
	expire := func() {
		t.Helper()
		if _, err := garage.db.DB.ExecContext(t.Context(),
			"UPDATE dadg_identities SET pay_valid_until = ?, pay_refresh_after = 0 WHERE user_id = ?",
			time.Now().Add(-time.Second).UnixNano(), user.ID); err != nil {
			t.Fatal(err)
		}
	}
	expire()
	create := func() *httptest.ResponseRecorder {
		return request(api, "POST", carsPath, `{"name":"Another car"}`, guest)
	}
	requireStatus(t, create(), http.StatusCreated)
	if requests.Load() != 2 {
		t.Fatalf("car creation did not renew automatically: calls=%d", requests.Load())
	}
	expire()
	offline.Store(true)
	requireErrorCode(t, create(), http.StatusForbidden, "car_limit_reached", "")
	if current := session(); current.User.CarLimit != 1 || len(current.Cars) != 2 || requests.Load() != 3 {
		t.Fatalf("outage should preserve cars, expire only the benefits and throttle retries: %+v, calls=%d", current, requests.Load())
	}
}

func TestDADGPayUnverifiedOffersPreserveEntitlementRefresh(t *testing.T) {
	t.Parallel()
	var offline atomic.Bool
	garage := payGarageWithCatalog(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/v1/bindings/link/entitlements" {
			t.Errorf("unexpected Pay action %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"link_id": "link", "generation": 1, "product_id": "checkin", "revision": 1,
			"features": map[string]bool{"checkin.premium": true}, "next_change_at": nil,
			"cache_until": time.Now().Add(time.Minute),
		})
	}, func(w http.ResponseWriter, r *http.Request) {
		if offline.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{
            "checkout_enabled":true,
            "plans":[{"id":"wrong","app_id":"other","features":{"checkin.premium":true,"checkin.analytics":true,"checkin.max_cars":5}}],
            "prices":[{"id":"price-30","plan_version_id":"wrong","currency":"RUB","amount":21000,"duration":{"kind":"fixed","unit":"day","count":30}}],
            "trial_policies":[{"id":"trial-30","plan_version_id":"wrong","duration":{"kind":"fixed","unit":"day","count":30}}]
        }`))
	})
	api := garage.handler
	browser := devLoginAs(t, api, ownerID)
	user := response[auth.Session](t, request(api, "GET", "/api/v1/me", "", browser), 200).User
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), user.ID, payIssuer, "subject", "link", 1); err != nil {
		t.Fatal(err)
	}
	for _, unavailable := range []bool{false, true} {
		offline.Store(unavailable)
		state := response[billingView](t, request(api, "POST", billingPath, `{"action":"refresh"}`, browser), 200)
		if state.CanCheckout || state.CanStartTrial || len(state.Offers) > 0 || state.TrialDuration != nil || state.PremiumUntil.IsZero() {
			t.Fatalf("unverified offers or lost Pro rights: %+v", state)
		}
		checkout := request(api, "POST", billingPath, `{"action":"checkout","checkoutScope":"`+state.CheckoutScope+`"}`, browser, "Idempotency-Key", "test")
		if unavailable {
			requireErrorCode(t, checkout, 502, "billing_unavailable", "")
		} else {
			requireErrorCode(t, checkout, 409, "billing_checkout_scope_changed", "")
		}
	}
}
