package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/domain"
)

func TestWave2AI(t *testing.T) {
	t.Parallel()
	today := domain.Today()
	tests := []struct {
		feature, path, request, pii, reply, invalidReply string
		ownerOnly                                        bool
		contains, excludes                               []string
	}{
		{
			feature: "symptom_draft", path: "/symptoms/draft-ai",
			request:      `{"consent":true,"text":"Стук при повороте"}`,
			pii:          `{"consent":true,"text":"Стук, телефон +7 (999) 555-55-55"}`,
			reply:        `{"note":"Стук при повороте","zones":["front"],"clarifyingQuestions":["На какой скорости?","При каждом повороте?"]}`,
			invalidReply: `{"note":"Стук","zones":["steering"],"clarifyingQuestions":["На какой скорости?","При каждом повороте?"]}`,
			contains:     []string{"Стук при повороте", "BMW 320i", "52000"},
		},
		{
			feature: "workshop_brief", path: "/symptoms/workshop-brief-ai",
			request: `{"consent":true}`, ownerOnly: true,
			reply:        `{"summary":"Стук при повороте.","checklist":["Проверить переднюю подвеску"],"questionsForMaster":["Как воспроизвести звук?"]}`,
			invalidReply: `{"summary":"Позвоните client@example.org","checklist":[],"questionsForMaster":[]}`,
			contains:     []string{"Стук при повороте", "Люфт", "Замена рычага", "[скрыто]"},
			excludes:     []string{"Замена масла", "Скрытая работа", "closed-issue"},
		},
		{
			feature: "bank_categorize", path: "/bank-imports/categorize-ai",
			request:      `{"consent":true,"items":[{"index":0,"merchant":"Кольцо Моторс","amountKopecks":250000}]}`,
			pii:          `{"consent":true,"items":[{"index":0,"merchant":"Кольцо Моторс **** 1234","amountKopecks":250000}]}`,
			reply:        `{"items":[{"index":0,"isAuto":true,"category":"service","confidence":0.85}]}`,
			invalidReply: `{"items":[{"index":0,"isAuto":true,"category":"shopping","confidence":0.85}]}`,
			ownerOnly:    true, contains: []string{`"index":0`, "Кольцо Моторс", `"amountKopecks":250000`},
		},
		{
			feature: "sale_listing", path: "/service-book/sale-listing-ai",
			request: `{"consent":true}`, ownerOnly: true,
			reply:        fmt.Sprintf(`{"title":"BMW 320i","body":"Пробег: 52000 км\n%s — Замена рычага","highlights":["%s — Замена рычага"]}`, today, today),
			invalidReply: `{"title":"BMW 320i","body":"С завода установлен полный привод","highlights":[]}`,
			contains:     []string{"BMW 320i", "2.0", "52000", "2020-01-01", "Замена рычага"},
			excludes:     []string{"Замена масла", "Скрытая работа", "100000", "А123ВС77", "WBA12345678901234", "Стук при повороте"},
		},
	}
	for _, tc := range tests {
		t.Run(tc.feature, func(t *testing.T) {
			t.Parallel()
			var calls atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				content := readDocumentAIProviderRequest(t, r)
				for _, expected := range tc.contains {
					if !strings.Contains(content, expected) {
						t.Errorf("provider input missing %q: %s", expected, content)
					}
				}
				for _, private := range append([]string{"client@example.org", "private-note"}, tc.excludes...) {
					if strings.Contains(content, private) {
						t.Errorf("provider input leaked %q: %s", private, content)
					}
				}
				switch calls.Add(1) {
				case 1:
					http.Error(w, "private upstream output", http.StatusServiceUnavailable)
				case 2:
					writeDocumentAIResult(w, tc.invalidReply)
				default:
					writeDocumentAIResult(w, tc.reply)
				}
			}))
			defer provider.Close()
			settings := assistantSettings(provider.URL)
			settings["AI_TEXT_MONTHLY_LIMIT"] = "1"
			f := openOpenAIGarage(t, settings)
			owner, editor := loginAs(t, f.handler, 751), loginAs(t, f.handler, 752)
			carID := listCars(t, f.handler, owner)[0].ID
			base := carPath(carID)
			post := func(cookie *http.Cookie, body string) *httptest.ResponseRecorder {
				return request(f.handler, http.MethodPost, base+tc.path, body, cookie)
			}
			requireErrorCode(t, post(owner, tc.request), 403, "club_required", "")
			requireClubAccount(t, f, 751)
			grantCarEditor(t, f, carID, 751, 752)
			requireErrorCode(t, post(editor, tc.request), 403, "club_required", "")
			requireClubAccount(t, f, 752)
			status := response[map[string]any](t, request(f.handler, "GET", base+"/assistant", "", editor), 200)
			if status["symptomDraftAvailable"] != true || status["ownerDraftsAvailable"] == true {
				t.Fatalf("unexpected editor feature status: %v", status)
			}
			seedWave2AI(t, f, owner, carID, today)
			actor := owner
			if tc.ownerOnly {
				requireErrorCode(t, post(editor, tc.request), 403, "club_required", "")
			} else {
				actor = editor
			}
			validationField := "consent"
			if tc.feature == "symptom_draft" {
				validationField = "text"
			}
			requireErrorCode(t, post(actor, strings.Replace(tc.request, `"consent":true`, `"consent":false`, 1)), 400, "validation_error", validationField)
			if tc.pii != "" {
				piiField := "text"
				if tc.feature == "bank_categorize" {
					piiField = "items"
				}
				requireErrorCode(t, post(actor, tc.pii), 400, "validation_error", piiField)
			}
			for range 2 {
				failed := post(actor, tc.request)
				requireErrorCode(t, failed, 502, "ai_unavailable", "")
				if strings.Contains(failed.Body.String(), "private upstream output") {
					t.Fatal("provider response leaked")
				}
			}
			result := response[map[string]any](t, post(actor, tc.request), 200)
			var expected map[string]any
			if err := json.Unmarshal([]byte(tc.reply), &expected); err != nil || !reflect.DeepEqual(result, expected) {
				t.Fatalf("response = %v, want %v (%v)", result, expected, err)
			}
			wrongMethod := request(f.handler, http.MethodDelete, base+tc.path, "", owner)
			requireErrorCode(t, wrongMethod, 405, "method_not_allowed", "")
			if wrongMethod.Header().Get("Allow") != "POST" {
				t.Fatalf("Allow = %q, want POST", wrongMethod.Header().Get("Allow"))
			}
			requireErrorCode(t, post(actor, tc.request), 429, "ai_quota_exceeded", "")
			if calls.Load() != 3 {
				t.Fatalf("expected three provider calls, got %d", calls.Load())
			}

			metrics, err := f.db.AIModelMetrics(t.Context(), "2000-01-01", "2100-01-01")
			if err != nil || len(metrics) != 1 || metrics[0].Feature != tc.feature || metrics[0].OkCalls != 1 ||
				(tc.feature == "bank_categorize" && metrics[0].FallbackCalls != 2) {
				t.Fatalf("unexpected metrics: %+v, %v", metrics, err)
			}
			for table, want := range map[string]int{"symptoms": 1, "expenses": 1, "service_logs": 3, "car_issues": 2} {
				var count int
				err := f.db.DB.QueryRowContext(t.Context(), "SELECT count(*) FROM "+table+" WHERE car_id = ?", carID).Scan(&count)
				if err != nil || count != want {
					t.Fatalf("unexpected %s count: %d, want %d (%v)", table, count, want, err)
				}
			}
			if err := f.db.SetWhitelist(t.Context(), memberID(t, f.db, 751), false, nil); err != nil {
				t.Fatal(err)
			}
			if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 751)"); err != nil {
				t.Fatal(err)
			}
			requireErrorCode(t, post(actor, tc.request), 403, "READ_ONLY", "")
		})
	}
}

func seedWave2AI(t *testing.T, f fixture, owner *http.Cookie, carID domain.CarID, today string) {
	t.Helper()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := f.db.DB.ExecContext(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE cars SET name='BMW 320i', spec='2.0', odometer_km=52000, plate='А123ВС77', vin='WBA12345678901234',
		ownership_purchase_date='2020-01-01', ownership_purchase_price_kopecks=100000 WHERE id = ?`, carID)
	exec(`INSERT INTO symptoms (car_id, recorded_date, note, service_zones)
		VALUES (?, ?, 'Стук при повороте client@example.org', '["front"]')`, carID, today)
	base := carPath(carID)
	for _, title := range []string{"Замена рычага", "Замена масла", "Скрытая работа"} {
		amount := ""
		if title == "Замена рычага" {
			amount = `,"amountKopecks":100000`
		}
		requireStatus(t, request(f.handler, "POST", base+"/service-logs", fmt.Sprintf(
			`{"title":%q,"kind":"repair","doneDate":%q,"comment":"private-note"%s}`, title, today, amount), owner), 201)
	}
	exec("UPDATE expenses SET source = 'qr' WHERE car_id = ?", carID)
	exec(`UPDATE service_logs SET service_zones = '["front"]' WHERE car_id = ? AND title = 'Замена рычага'`, carID)
	exec(`UPDATE service_logs SET service_zones = '["engine"]' WHERE car_id = ? AND title = 'Замена масла'`, carID)
	for _, title := range []string{"Люфт", "closed-issue"} {
		requireStatus(t, request(f.handler, "POST", base+"/issues", fmt.Sprintf(
			`{"title":%q,"severity":"low","reportedDate":%q}`, title, today), owner), 201)
	}
	exec("UPDATE car_issues SET status = 'resolved' WHERE car_id = ? AND title = 'closed-issue'", carID)
}

func TestWave2AIDisabled(t *testing.T) {
	t.Parallel()
	f := openOpenAIGarage(t, nil)
	owner := loginAs(t, f.handler, 753)
	requireClubAccount(t, f, 753)
	path := carPath(listCars(t, f.handler, owner)[0].ID)
	for _, route := range []string{"/symptoms/draft-ai", "/symptoms/workshop-brief-ai", "/bank-imports/categorize-ai", "/service-book/sale-listing-ai"} {
		requireErrorCode(t, request(f.handler, "POST", path+route, `{"consent":true}`, owner), 503, "ai_disabled", "")
	}
}
