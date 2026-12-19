package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func visionPhotoRequest(t *testing.T, handler http.Handler, path string, actor *http.Cookie, data []byte, consent string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if consent != "" {
		if err := writer.WriteField("consent", consent); err != nil {
			t.Fatal(err)
		}
	}
	file, err := writer.CreateFormFile("file", "dashboard.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(data); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, path, &body)
	r.Header.Set("Content-Type", writer.FormDataContentType())
	r.AddCookie(actor)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func TestVisionAIRecognition(t *testing.T) {
	t.Parallel()
	const marker = "private-photo-metadata"
	photo := append(makeTestCarPNG(40, 30, false), marker...)
	for _, tc := range []struct {
		name, path, prompt, result string
	}{
		{"estimate", "/estimates/recognize-vision", "1С", `{"date":"2025-01-02","odometerKm":61000,"totalKopecks":12300,"items":[{"kind":"work","name":"Замена масла","amountKopecks":12300,"operationCode":"unknown","zone":"unknown"}],"warnings":["Проверьте итог"]}`},
		{"odometer", "/odometer/recognize-vision", "Trip A/B", `{"odometerKm":40000,"unit":"mi","confidence":"high"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload struct {
					Model    string
					Store    *bool
					Messages []struct{ Content json.RawMessage }
				}
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.Model != "vision-test" ||
					payload.Store == nil || *payload.Store || len(payload.Messages) != 2 {
					t.Errorf("unexpected provider request: %+v, %v", payload, err)
					http.Error(w, "invalid request", 500)
					return
				}
				var parts []struct {
					ImageURL struct{ URL string } `json:"image_url"`
				}
				err := json.Unmarshal(payload.Messages[1].Content, &parts)
				if err != nil || len(parts) != 2 || !strings.Contains(string(payload.Messages[0].Content), tc.prompt) {
					t.Errorf("expected a multimodal request with %q in the system prompt", tc.prompt)
				} else {
					url := parts[1].ImageURL.URL
					data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:image/jpeg;base64,"))
					if err != nil || http.DetectContentType(data) != "image/jpeg" || bytes.Contains(data, []byte(marker)) {
						t.Error("expected re-encoded photo with metadata removed")
					}
				}
				if calls.Add(1) == 1 {
					http.Error(w, "private provider details", 503)
					return
				}
				writeDocumentAIResult(w, tc.result)
			}))
			defer provider.Close()
			settings := assistantSettings(provider.URL)
			delete(settings, "OPENAI_ASSISTANT_MODEL")
			settings["OPENAI_STUDIO_VISION_MODEL"] = "vision-test"
			settings["AI_TEXT_MONTHLY_LIMIT"] = "1"
			f := openOpenAIGarage(t, settings)
			owner, editor := loginAs(t, f.handler, 761), loginAs(t, f.handler, 762)
			carID := listCars(t, f.handler, owner)[0].ID
			car := carPath(carID)
			post := func(actor *http.Cookie, data []byte, consent string) *httptest.ResponseRecorder {
				return visionPhotoRequest(t, f.handler, car+tc.path, actor, data, consent)
			}
			requireErrorCode(t, post(owner, photo, "1"), 403, "club_required", "")
			requireClubAccount(t, f, 761)
			requireClubAccount(t, f, 762)
			grantCarEditor(t, f, carID, 761, 762)
			status := response[struct {
				VisionAvailable bool
				Available       bool
				Provider        string
			}](t, request(f.handler, "GET", car+"/assistant", "", owner), 200)
			if !status.VisionAvailable || status.Available || status.Provider != strings.TrimPrefix(provider.URL, "http://") {
				t.Fatalf("unexpected vision status: %+v", status)
			}
			actor, actorID := owner, int64(761)
			if tc.name == "estimate" {
				requireErrorCode(t, post(editor, photo, "1"), 403, "club_required", "")
			} else {
				actor, actorID = editor, 762
				requireStatus(t, request(f.handler, "POST", car+"/odometer",
					fmt.Sprintf(`{"odometerKm":65000,"recordedDate":%q}`, domain.Today()), owner), 201)
			}
			requireErrorCode(t, post(actor, photo, ""), 400, "validation_error", "consent")
			requireErrorCode(t, post(actor, []byte("not an image"), "1"), 415, "invalid_photo", "file")
			requireErrorCode(t, post(actor, photo, "1"), 502, "ai_unavailable", "")
			w := post(actor, photo, "true")
			if tc.name == "estimate" {
				draft := response[struct {
					Parser         string
					AIItems        []ai.EstimateParsedLine
					AIDate         string
					AIOdometerKm   int64
					AITotalKopecks int64
					AIWarnings     []string
					AIMetricID     int64
				}](t, w, 200)
				if draft.Parser != "ai" || len(draft.AIItems) != 1 || draft.AIDate != "2025-01-02" ||
					draft.AIOdometerKm != 61000 || draft.AITotalKopecks != 12300 || len(draft.AIWarnings) != 1 ||
					draft.AIItems[0].OperationCode != "" || draft.AIItems[0].Zone != "" || draft.AIMetricID <= 0 {
					t.Fatalf("unexpected estimate: %+v", draft)
				}
				save := fmt.Sprintf(`{"text":"Замена масла 123","aiMetricId":%d}`, draft.AIMetricID)
				requireStatus(t, request(f.handler, "POST", car+"/estimates", save, owner, "Idempotency-Key", "vision-estimate"), 201)
				var confirmed bool
				if err := f.db.DB.QueryRowContext(t.Context(), "SELECT confirmed FROM ai_call_metrics WHERE id=?", draft.AIMetricID).Scan(&confirmed); err != nil || !confirmed {
					t.Fatalf("metric confirmed=%v, err=%v", confirmed, err)
				}
			} else {
				result := response[ai.OdometerVisionResult](t, w, 200)
				if result.OdometerKm != 40000 || result.Unit != "mi" || result.Confidence != "high" ||
					result.Warning != "Пробег меньше последнего записанного" {
					t.Fatalf("unexpected odometer result: %+v", result)
				}
				current := response[domain.Car](t, request(f.handler, "GET", car, "", owner), 200)
				if current.OdometerKm != 65000 {
					t.Fatalf("recognition changed odometer to %d", current.OdometerKm)
				}
			}
			requireErrorCode(t, post(actor, photo, "1"), 429, "ai_quota_exceeded", "")
			if err := f.db.SetWhitelist(t.Context(), memberID(t, f.db, actorID), false, nil); err != nil {
				t.Fatal(err)
			}
			if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites"); err != nil {
				t.Fatal(err)
			}
			requireErrorCode(t, post(actor, photo, "1"), 403, "READ_ONLY", "")
			if calls.Load() != 2 {
				t.Fatalf("provider called %d times, want 2", calls.Load())
			}
		})
	}
}

func TestFastModelRouting(t *testing.T) {
	t.Parallel()
	models := make(chan string, 2)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Model string }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode provider request: %v", err)
		}
		models <- payload.Model
		if payload.Model == "fast-test" {
			writeDocumentAIResult(w, `{"items":[{"category":"wash","amountKopecks":90000,"fullTank":false,"date":"","comment":"мойка"}]}`)
		} else {
			writeDocumentAIResult(w, `{"answer":"ТО в марте"}`)
		}
	}))
	defer provider.Close()
	settings := assistantSettings(provider.URL)
	settings["OPENAI_FAST_MODEL"] = "fast-test"
	f := openOpenAIGarage(t, settings)
	owner := devLogin(t, f.handler)
	car := carPath(listCars(t, f.handler, owner)[0].ID)
	voice := response[voiceParseBody](t, request(f.handler, "POST", car+"/voice/parse", `{"text":"мойка 900","useAi":true}`, owner), 200)
	if voice.Parser != "ai" {
		t.Fatalf("voice did not return AI draft: %+v", voice)
	}
	requireStatus(t, request(f.handler, "POST", car+"/assistant", questionJSON, owner), 200)
	if len(models) != 2 {
		t.Fatalf("got %d provider requests, want 2", len(models))
	}
	if fast, assistant := <-models, <-models; fast != "fast-test" || assistant != "test-model" {
		t.Fatalf("unexpected models: voice=%q assistant=%q", fast, assistant)
	}
}
