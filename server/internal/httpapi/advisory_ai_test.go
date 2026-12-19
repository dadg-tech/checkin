package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
)

const repairAdvisoryBody = `{"consent":true,"marketValueKopecks":100000000,"annualCostKopecks":10000000,"plannedRepairKopecks":6000000,"forecast12mKopecks":16000000,"repairRatioPercent":16,"recommendationHint":"borderline"}`
const partsAdvisoryBody = `{"consent":true,"zone":"brakes","name":"Колодки","axle":"front"}`

func TestAdvisoryAI(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		feature, path, body string
	}{
		{"repair_vs_sell", "/analytics/repair-vs-sell-ai", repairAdvisoryBody},
		{"parts_compare", "/parts-plan/compare-ai", partsAdvisoryBody},
	} {
		t.Run(tc.feature, func(t *testing.T) {
			t.Parallel()
			var calls atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				input := readDocumentAIProviderRequest(t, r)
				for _, private := range []string{"owner@example.org", "А123ВС77", "A123BC77", "WBA12345678901234", "shop.example", "OTHER-AXLE"} {
					if strings.Contains(input, private) {
						t.Errorf("provider input contains %q", private)
					}
				}
				attempt := calls.Add(1)
				if attempt == 1 {
					http.Error(w, "private upstream error", http.StatusServiceUnavailable)
					return
				}
				advisoryProviderResult(t, w, tc.feature, input, attempt == 2)
			}))
			defer provider.Close()

			settings := assistantSettings(provider.URL)
			settings["AI_TEXT_MONTHLY_LIMIT"] = "1"
			f := openOpenAIGarage(t, settings)
			const ownerID, editorID = 754, 755
			owner, editor := loginAs(t, f.handler, ownerID), loginAs(t, f.handler, editorID)
			carID := listCars(t, f.handler, owner)[0].ID
			base := carPath(carID)
			post := func(actor *http.Cookie, body string) *httptest.ResponseRecorder {
				return request(f.handler, http.MethodPost, base+tc.path, body, actor)
			}
			requireErrorCode(t, post(owner, tc.body), 403, "club_required", "")
			requireClubAccount(t, f, ownerID)
			requireClubAccount(t, f, editorID)
			grantCarEditor(t, f, carID, ownerID, editorID)
			requireErrorCode(t, post(editor, tc.body), 403, "club_required", "")
			requireErrorCode(t, post(owner, strings.Replace(tc.body, `"consent":true,`, "", 1)), 400, "validation_error", "consent")
			if _, err := f.db.DB.ExecContext(t.Context(), `UPDATE cars
				SET name='BMW 320i А123ВС77', spec='2.0 owner@example.org', plate='А123ВС77', vin='WBA12345678901234', odometer_km=52000
				WHERE id=?`, carID); err != nil {
				t.Fatal(err)
			}
			if tc.feature == "parts_compare" {
				save := func(i int, sku, axle, tier string, amount int) {
					t.Helper()
					path := fmt.Sprintf("%s/parts-plan/00000000-0000-4000-8000-%012d", base, i)
					body := fmt.Sprintf(`{"zone":"brakes","name":"Колодки","axle":%q,"manufacturer":"Марка","sku":%q,"tier":%q,"amountKopecks":%d,"purchaseUrl":"https://shop.example/parts"}`, axle, sku, tier, amount)
					requireStatus(t, request(f.handler, http.MethodPut, path, body, owner), 204)
				}
				save(1, "OEM-123", "front", "oem", 500000)
				save(2, "OTHER-AXLE", "rear", "brand", 300000)
				requireErrorCode(t, post(owner, tc.body), 400, "validation_error", "candidates")
				save(3, "BRAND-456", "front", "brand", 350000)
			} else {
				for _, field := range []string{"marketValueKopecks", "annualCostKopecks", "plannedRepairKopecks", "forecast12mKopecks", "repairRatioPercent"} {
					var invalid map[string]any
					if err := json.Unmarshal([]byte(tc.body), &invalid); err != nil {
						t.Fatal(err)
					}
					invalid[field] = -1
					raw, err := json.Marshal(invalid)
					if err != nil {
						t.Fatal(err)
					}
					requireErrorCode(t, post(owner, string(raw)), 400, "validation_error", field)
				}
			}
			if calls.Load() != 0 {
				t.Fatalf("invalid requests reached provider %d times", calls.Load())
			}
			failed := post(owner, tc.body)
			requireErrorCode(t, failed, 502, "ai_unavailable", "")
			if strings.Contains(failed.Body.String(), "private upstream error") {
				t.Fatal("provider error leaked")
			}
			requireErrorCode(t, post(owner, tc.body), 502, "ai_unavailable", "")
			if tc.feature == "parts_compare" {
				got := response[ai.PartsCompareResult](t, post(owner, tc.body), 200)
				if len(got.Tradeoffs) != 2 || !strings.Contains(got.BestValueLabel, "BRAND-456") ||
					len(got.CheckBeforeOrder) == 0 || !strings.Contains(got.CheckBeforeOrder[0], "OEM") {
					t.Fatalf("unexpected comparison: %+v", got)
				}
			} else {
				got := response[ai.RepairVsSellResult](t, post(owner, tc.body), 200)
				if got.Verdict != "borderline" || got.Summary == "" || len(got.ProsRepair) != 1 || len(got.ProsSell) != 1 || len(got.Watchouts) != 1 {
					t.Fatalf("unexpected advisory: %+v", got)
				}
			}
			requireErrorCode(t, post(owner, tc.body), 429, "ai_quota_exceeded", "")
			if calls.Load() != 3 {
				t.Fatalf("provider calls = %d, want 3", calls.Load())
			}
			metrics, err := f.db.AIModelMetrics(t.Context(), "2000-01-01", "2100-01-01")
			if err != nil || len(metrics) != 1 || metrics[0].Feature != tc.feature || metrics[0].OkCalls != 1 {
				t.Fatalf("unexpected metrics: %+v, %v", metrics, err)
			}
			if err := f.db.SetWhitelist(t.Context(), memberID(t, f.db, ownerID), false, nil); err != nil {
				t.Fatal(err)
			}
			if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = ?)", ownerID); err != nil {
				t.Fatal(err)
			}
			requireErrorCode(t, post(owner, tc.body), 403, "READ_ONLY", "")
		})
	}
}

func advisoryProviderResult(t *testing.T, w http.ResponseWriter, feature, input string, invalid bool) {
	t.Helper()
	var result any
	switch feature {
	case "parts_compare":
		var payload struct {
			ai.PartsCompareInput
			Summaries        []string
			AllowedTradeoffs []ai.PartsCompareTradeoff
			ValueLabels      []string
			Checks           []string
		}
		err := json.Unmarshal([]byte(input), &payload)
		if err != nil || len(payload.Candidates) != 2 || len(payload.AllowedTradeoffs) != 2 || len(payload.ValueLabels) != 1 ||
			len(payload.Checks) == 0 || len(payload.Summaries) == 0 || payload.Zone != "brakes" ||
			payload.OdometerKm != 52000 || payload.Name != "Колодки" {
			t.Errorf("unexpected parts payload: %+v, %v", payload, err)
			return
		}
		if invalid {
			payload.AllowedTradeoffs[0].Cons = "Подходит без проверки, закажите артикул FAKE-789."
		}
		result = ai.PartsCompareResult{
			Summary: payload.Summaries[0], BestValueLabel: payload.ValueLabels[0],
			Tradeoffs: payload.AllowedTradeoffs, CheckBeforeOrder: payload.Checks[:1],
		}
	case "repair_vs_sell":
		var payload struct {
			ai.RepairVsSellInput
			Summaries []string
			Allowed   ai.RepairVsSellResult
		}
		err := json.Unmarshal([]byte(input), &payload)
		if err != nil || len(payload.Summaries) == 0 || len(payload.Allowed.ProsRepair) == 0 ||
			len(payload.Allowed.ProsSell) == 0 || len(payload.Allowed.Watchouts) == 0 ||
			payload.MarketValueKopecks != 100000000 || payload.AnnualCostKopecks != 10000000 ||
			payload.PlannedRepairKopecks != 6000000 || payload.Forecast12mKopecks != 16000000 ||
			payload.RepairRatioPercent != 16 || payload.OdometerKm != 52000 {
			t.Errorf("unexpected repair payload: %+v, %v", payload, err)
			return
		}
		result = ai.RepairVsSellResult{
			Verdict: payload.RecommendationHint, Summary: payload.Summaries[0],
			ProsRepair: payload.Allowed.ProsRepair[:1], ProsSell: payload.Allowed.ProsSell[:1],
			Watchouts: payload.Allowed.Watchouts[:1],
		}
		if invalid {
			bad := result.(ai.RepairVsSellResult)
			bad.ProsSell = []string{"Автомобиль потеряет 200 000 ₽ за год."}
			result = bad
		}
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Error(err)
		return
	}
	writeDocumentAIResult(w, string(raw))
}

func TestAdvisoryAIDisabled(t *testing.T) {
	t.Parallel()
	f := openOpenAIGarage(t, nil)
	owner := loginAs(t, f.handler, 756)
	requireClubAccount(t, f, 756)
	base := carPath(listCars(t, f.handler, owner)[0].ID)
	for path, body := range map[string]string{
		"/analytics/repair-vs-sell-ai": repairAdvisoryBody,
		"/parts-plan/compare-ai":       partsAdvisoryBody,
	} {
		requireErrorCode(t, request(f.handler, http.MethodPost, base+path, body, owner), 503, "ai_disabled", "")
	}
}
