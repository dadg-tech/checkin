package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

type reviewOrderView struct {
	PriceKopecks int64                   `json:"priceKopecks"`
	Status       string                  `json:"status"`
	CheckoutURL  string                  `json:"checkoutUrl"`
	Report       *ai.EstimateAuditResult `json:"report"`
}

func TestReviewOrderDisabledWithoutPay(t *testing.T) {
	t.Parallel()
	f := openOpenAIGarage(t, nil)
	cookie := loginAs(t, f.handler, 8101)
	car := carPath(listCars(t, f.handler, cookie)[0].ID)
	saved := response[store.AgreedEstimate](t, request(f.handler, "POST", car+"/estimates",
		`{"text":"Замена масла 8500"}`, cookie, "Idempotency-Key", "save"), 201)
	statusURL := fmt.Sprintf("%s/estimates/review?estimateId=%d", car, saved.ID)
	view := response[reviewOrderView](t, request(f.handler, "GET", statusURL, "", cookie), 200)
	if view.Status != "disabled" || view.CheckoutURL != "" || view.Report != nil {
		t.Fatalf("unconfigured review offer: %+v", view)
	}
}

func TestReviewOrderPaymentReplayAndRecovery(t *testing.T) {
	t.Parallel()
	var paid, sandbox atomic.Bool
	var checkouts, generations atomic.Int32
	var first sync.Once
	var orderKey string
	pay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/catalog" && r.Method == "GET" {
			fmt.Fprintf(w, `{"checkout_enabled":true,"auto_renew_supported":%t,"prices":[{"id":"review-199","amount":19900,"currency":"RUB"}]}`, sandbox.Load())
			return
		}
		if r.URL.Path == "/internal/v1/bindings/link/entitlements" && r.Method == "GET" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.Method != "POST" || r.URL.Path != "/internal/v1/checkouts" ||
			r.Header.Get("Authorization") != "Bearer test-app-key" || r.Header.Get("X-App-ID") != mockDADGClientID {
			t.Errorf("unexpected Pay request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var payload struct {
			PriceID    string `json:"price_id"`
			LinkID     string `json:"link_id"`
			Generation int64  `json:"link_generation"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.PriceID != "review-199" || payload.LinkID != "link" || payload.Generation != 1 {
			t.Errorf("wrong review checkout: %+v, %v", payload, err)
		}
		key := r.Header.Get("Idempotency-Key")
		first.Do(func() { orderKey = key })
		if key == "" || key != orderKey {
			t.Error("checkout did not reuse the original payment key")
		}
		checkouts.Add(1)
		if paid.Load() {
			_, _ = w.Write([]byte(`{"id":"payment-1","status":"succeeded","price_id":"review-199"}`))
			return
		}
		_, _ = w.Write([]byte(`{"id":"payment-1","status":"pending","price_id":"review-199","confirmation_url":"https://payments.example/review"}`))
	}))
	defer pay.Close()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		generations.Add(1)
		var input ai.EstimateAuditInput
		if err := json.Unmarshal([]byte(readDocumentAIProviderRequest(t, r)), &input); err != nil || input.EstimateText != "Замена масла 8500" {
			t.Errorf("wrong saved estimate: %q, %v", input.EstimateText, err)
		}
		writeDocumentAIResult(w, `{"summary":"Уточните состав работ.","duplicates":[],"priceAndScopeFlags":[],"questionsForMaster":["Что входит в цену?","Какое масло указано?","Есть ли гарантия?"]}`)
	}))
	defer provider.Close()

	p, err := httpapi.DADGPayFromEnv(func(key string) string {
		return map[string]string{
			"DADG_PAY_ENABLED": "1", "DADG_PAY_INTERNAL_URL": pay.URL,
			"DADG_PAY_PUBLIC_URL": "https://pay.example", "DADG_PAY_APP_ID": mockDADGClientID,
			"DADG_PAY_APP_TOKEN": "test-app-key", "DADG_PAY_PRICE_ID": "price-30",
			"DADG_PAY_REVIEW_PRICE_ID": "review-199", "DADG_ID_ISSUER": payIssuer,
			"DADG_ID_CLIENT_ID": mockDADGClientID, "DADG_ID_REDIRECT_URL": mockDADGCallback,
		}[key]
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg := auth.Config{DevBypass: true, OwnerTelegramID: ownerID, BotToken: testBotToken,
		DADGIssuer: payIssuer, DADGClientID: mockDADGClientID, DADGRedirectURL: mockDADGCallback}
	app := httpapi.Config{DataDir: t.TempDir(), DADGPay: p, OpenAIEnv: openAIEnv(assistantSettings(provider.URL))}
	f := openGarageWithConfig(t, cfg, app)
	p.ConfigureStore(f.db)
	cookie := devLoginAs(t, f.handler, 8102)
	user := response[auth.Session](t, request(f.handler, "GET", "/api/v1/me", "", cookie), 200).User
	if err := f.db.LinkDADGIdentityWithLink(t.Context(), user.ID, payIssuer, "subject", "link", 1); err != nil {
		t.Fatal(err)
	}
	car := carPath(listCars(t, f.handler, cookie)[0].ID)
	saved := response[store.AgreedEstimate](t, request(f.handler, "POST", car+"/estimates",
		`{"text":"Замена масла 8500"}`, cookie, "Idempotency-Key", "save"), 201)
	path := car + "/estimates/review"
	statusURL := fmt.Sprintf("%s?estimateId=%d", path, saved.ID)
	get := func() *httptest.ResponseRecorder { return request(f.handler, "GET", statusURL, "", cookie) }
	post := func(action string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"estimateId":%d,"action":%q,"consent":true}`, saved.ID, action)
		return request(f.handler, "POST", path, body, cookie)
	}
	expect := func(w *httptest.ResponseRecorder, status string) reviewOrderView {
		t.Helper()
		view := response[reviewOrderView](t, w, 200)
		if view.Status != status || (view.Report != nil) != (status == "ready") {
			t.Fatalf("expected %s, got %+v", status, view)
		}
		return view
	}
	expect(get(), "disabled")
	expect(post("checkout"), "disabled")
	if checkouts.Load() != 0 {
		t.Fatal("checkout attempted outside sandbox")
	}
	sandbox.Store(true)
	if offer := expect(get(), "available"); offer.PriceKopecks != 19900 {
		t.Fatalf("wrong catalog price: %d", offer.PriceKopecks)
	}
	if pending := expect(post("checkout"), "pending"); pending.CheckoutURL != "https://payments.example/review" {
		t.Fatalf("missing confirmation URL: %+v", pending)
	}
	expect(get(), "pending")
	requireErrorCode(t, post("generate"), 409, "review_payment_required", "")
	if generations.Load() != 0 || checkouts.Load() != 1 {
		t.Fatal("status or unpaid generation contacted an upstream provider")
	}
	paid.Store(true)
	expect(post("checkout"), "succeeded")
	expect(get(), "succeeded")
	ready := expect(post("generate"), "ready")
	if ready.Report.Summary != "Уточните состав работ." || len(ready.Report.QuestionsForMaster) != 3 {
		t.Fatalf("unexpected report: %+v", ready.Report)
	}
	expect(post("generate"), "ready")
	f.close()
	app.OpenAIEnv = openAIEnv(nil)
	f = openGarageWithConfig(t, cfg, app)
	p.ConfigureStore(f.db)
	cookie = devLoginAs(t, f.handler, 8102)
	recovered := expect(get(), "ready")
	if !reflect.DeepEqual(recovered.Report, ready.Report) || generations.Load() != 1 || checkouts.Load() != 2 {
		t.Fatalf("report not restored locally: %+v, AI calls %d, Pay checkouts %d", recovered.Report, generations.Load(), checkouts.Load())
	}
}
