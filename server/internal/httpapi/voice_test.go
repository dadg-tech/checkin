package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/intake"
)

type voiceTranscriberFunc func(context.Context, []byte, string) (string, error)

func (f voiceTranscriberFunc) Transcribe(ctx context.Context, data []byte, contentType string) (string, error) {
	return f(ctx, data, contentType)
}

type voiceStatusBody struct {
	AudioAvailable    bool   `json:"audioAvailable"`
	AIParserAvailable bool   `json:"aiParserAvailable"`
	AIProvider        string `json:"aiProvider"`
	ExternalHost      string `json:"externalHost"`
	ConsentKey        string `json:"consentKey"`
}

type voiceParseItem struct {
	Category      domain.Category `json:"category"`
	AmountKopecks domain.Kopecks  `json:"amountKopecks"`
	LitersML      *int64          `json:"litersMl"`
	OdometerKm    *int64          `json:"odometerKm"`
	FullTank      bool            `json:"fullTank"`
	Date          string          `json:"date"`
	Comment       string          `json:"comment"`
	Warnings      []string        `json:"warnings"`
}

type voiceParseBody struct {
	Transcript string           `json:"transcript"`
	Parser     string           `json:"parser"`
	Items      []voiceParseItem `json:"items"`
	Warnings   []string         `json:"warnings"`
}

func openVoiceAPI(t *testing.T, engine *intake.Engine, assistantURL string) fixture {
	t.Helper()
	var settings map[string]string
	if assistantURL != "" {
		settings = assistantSettings(assistantURL)
	}
	return openGarageWithConfig(t, devConfig(), httpapi.Config{
		DataDir: t.TempDir(), Intake: engine, OpenAIEnv: openAIEnv(settings),
	})
}

func voiceMultipartRequest(t *testing.T, handler http.Handler, path string, cookie *http.Cookie, data []byte, partType, filename string, fields map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, value := range fields {
		if err := writer.WriteField(key, value); err != nil {
			t.Fatal(err)
		}
	}
	header := make(textproto.MIMEHeader)
	header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="audio"; filename="%s"`, filename))
	if partType != "" {
		header.Set("Content-Type", partType)
	}
	part, err := writer.CreatePart(header)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, path, &body)
	r.Header.Set("Content-Type", writer.FormDataContentType())
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func TestVoiceStatus(t *testing.T) {
	t.Parallel()

	t.Run("disabled", func(t *testing.T) {
		t.Parallel()
		api := openVoiceAPI(t, nil, "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/status"
		w := request(api, "GET", path, "", owner)
		status := response[voiceStatusBody](t, w, http.StatusOK)
		if status.AudioAvailable || status.AIParserAvailable || status.AIProvider != "" || status.ExternalHost != "" || status.ConsentKey != "" {
			t.Fatalf("status = %+v", status)
		}
		if strings.Contains(w.Body.String(), "aiProvider") || strings.Contains(w.Body.String(), "externalHost") || strings.Contains(w.Body.String(), "consentKey") {
			t.Fatalf("disclosure leaked: %s", w.Body.String())
		}
	})

	t.Run("local whisper", func(t *testing.T) {
		t.Parallel()
		engine := intake.NewEngine(nil, voiceTranscriberFunc(func(context.Context, []byte, string) (string, error) {
			return "мойка 900", nil
		}), nil)
		api := openVoiceAPI(t, engine, "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/status"
		status := response[voiceStatusBody](t, request(api, "GET", path, "", owner), http.StatusOK)
		if !status.AudioAvailable || status.AIParserAvailable || status.ExternalHost != "" || status.ConsentKey != "" {
			t.Fatalf("status = %+v", status)
		}
	})

	t.Run("external stt disclosure", func(t *testing.T) {
		t.Parallel()
		service := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"text":"мойка 900"}`)
		}))
		defer service.Close()
		remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{HTTPClient: service.Client(), BaseURL: service.URL, TranscribeModel: "whisper-1"})
		if err != nil {
			t.Fatal(err)
		}
		engine := intake.NewEngine(nil, nil, remote)
		api := openVoiceAPI(t, engine, "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/status"
		status := response[voiceStatusBody](t, request(api, "GET", path, "", owner), http.StatusOK)
		wantHost := strings.TrimPrefix(service.URL, "https://")
		if !status.AudioAvailable || status.AIParserAvailable || status.ExternalHost != wantHost || status.ConsentKey == "" {
			t.Fatalf("status = %+v, host = %q", status, wantHost)
		}
	})

	t.Run("assistant parser available", func(t *testing.T) {
		t.Parallel()
		service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "unused", 500)
		}))
		defer service.Close()
		api := openVoiceAPI(t, nil, service.URL).handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/status"
		w := request(api, "GET", path, "", owner)
		status := response[voiceStatusBody](t, w, http.StatusOK)
		wantHost := strings.TrimPrefix(service.URL, "http://")
		if !status.AIParserAvailable || status.AIProvider != wantHost {
			t.Fatalf("status = %+v, host = %q", status, wantHost)
		}
	})

	t.Run("read-only hides audio and external disclosure", func(t *testing.T) {
		t.Parallel()
		service := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"text":"мойка 900"}`)
		}))
		defer service.Close()
		remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{HTTPClient: service.Client(), BaseURL: service.URL, TranscribeModel: "whisper-1"})
		if err != nil {
			t.Fatal(err)
		}
		garage := openVoiceAPI(t, intake.NewEngine(nil, nil, remote), "")
		owner := devLogin(t, garage.handler)
		carID := listCars(t, garage.handler, owner)[0].ID
		if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
			t.Fatal(err)
		}
		w := request(garage.handler, "GET", carPath(carID)+"/voice/status", "", owner)
		status := response[voiceStatusBody](t, w, http.StatusOK)
		if status.AudioAvailable || status.AIParserAvailable || status.ExternalHost != "" || status.ConsentKey != "" {
			t.Fatalf("status = %+v", status)
		}
		if strings.Contains(w.Body.String(), "externalHost") || strings.Contains(w.Body.String(), "consentKey") {
			t.Fatalf("disclosure leaked to read-only: %s", w.Body.String())
		}
	})

	t.Run("archived car hides audio, ai, and disclosure", func(t *testing.T) {
		t.Parallel()
		service := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"text":"мойка 900"}`)
		}))
		defer service.Close()
		remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{HTTPClient: service.Client(), BaseURL: service.URL, TranscribeModel: "whisper-1"})
		if err != nil {
			t.Fatal(err)
		}
		garage := openVoiceAPI(t, intake.NewEngine(nil, nil, remote), service.URL)
		owner := devLogin(t, garage.handler)
		carID := listCars(t, garage.handler, owner)[0].ID
		requireStatus(t, request(garage.handler, "POST", carPath(carID)+"/archive", "", owner), http.StatusNoContent)
		w := request(garage.handler, "GET", carPath(carID)+"/voice/status", "", owner)
		status := response[voiceStatusBody](t, w, http.StatusOK)
		if status.AudioAvailable || status.AIParserAvailable || status.AIProvider != "" || status.ExternalHost != "" || status.ConsentKey != "" {
			t.Fatalf("status = %+v", status)
		}
		body := w.Body.String()
		if strings.Contains(body, "aiProvider") || strings.Contains(body, "externalHost") || strings.Contains(body, "consentKey") {
			t.Fatalf("disclosure leaked for archived car: %s", body)
		}
	})
}

func TestVoiceParseText(t *testing.T) {
	t.Parallel()
	today := time.Now().Format(time.DateOnly)
	garage := openVoiceAPI(t, nil, "")
	api := garage.handler
	owner := devLogin(t, api)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/voice/parse"

	requireStatus(t, request(api, "POST", path, `{"text":"мойка 900"}`, nil), http.StatusUnauthorized)

	body := response[voiceParseBody](t, request(api, "POST", path, `{"text":"заправка 3400 52л пробег 91200 и мойка 900"}`, owner), http.StatusOK)
	if body.Transcript != "заправка 3400 52л пробег 91200 и мойка 900" || body.Parser != "local" || len(body.Items) != 2 || len(body.Warnings) != 0 {
		t.Fatalf("response = %+v", body)
	}
	fuel, wash := body.Items[0], body.Items[1]
	if fuel.Category != domain.Fuel || fuel.AmountKopecks != 340000 || fuel.LitersML == nil || *fuel.LitersML != 52000 ||
		fuel.OdometerKm == nil || *fuel.OdometerKm != 91200 || fuel.Date != today {
		t.Fatalf("fuel = %+v", fuel)
	}
	if wash.Category != domain.Wash || wash.AmountKopecks != 90000 || wash.Date != today {
		t.Fatalf("wash = %+v", wash)
	}

	for _, tc := range []struct {
		name, payload, code, field string
	}{
		{"empty", `{"text":"   "}`, "validation_error", "text"},
		{"missing", `{}`, "validation_error", "text"},
		{"too long", `{"text":"` + strings.Repeat("а", 1501) + `"}`, "validation_error", "text"},
		{"nul byte", "{\"text\":\"мойка\\u0000900\"}", "validation_error", "text"},
		{"unknown field", `{"text":"мойка 900","extra":1}`, "invalid_json", ""},
		{"malformed", `{`, "invalid_json", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireErrorCode(t, request(api, "POST", path, tc.payload, owner), http.StatusBadRequest, tc.code, tc.field)
		})
	}

	requireStatus(t, request(api, "POST", carPath(carID)+"/odometer",
		fmt.Sprintf(`{"odometerKm":95000,"recordedDate":%q}`, today), owner), http.StatusCreated)
	low := response[voiceParseBody](t, request(api, "POST", path, `{"text":"заправка 3400 52л пробег 91200"}`, owner), http.StatusOK)
	if len(low.Items) != 1 || len(low.Items[0].Warnings) != 1 || low.Items[0].Warnings[0] != "Пробег меньше последнего записанного" {
		t.Fatalf("odometer warning = %+v", low.Items)
	}

	if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", path, `{"text":"мойка 900"}`, owner), http.StatusForbidden, "READ_ONLY", "")
}

func TestVoiceParseValidationBeforeRateLimit(t *testing.T) {
	t.Parallel()
	api := openVoiceAPI(t, nil, "").handler
	owner := devLogin(t, api)
	path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
	for range 25 {
		requireErrorCode(t, request(api, "POST", path, `{"text":"   "}`, owner),
			http.StatusBadRequest, "validation_error", "text")
	}
	for range 20 {
		requireStatus(t, request(api, "POST", path, `{"text":"мойка 900"}`, owner), http.StatusOK)
	}
	w := request(api, "POST", path, `{"text":"мойка 900"}`, owner)
	requireErrorCode(t, w, http.StatusTooManyRequests, "voice_limit", "")
	if w.Header().Get("Retry-After") == "" {
		t.Fatal("missing Retry-After header")
	}
}

func TestVoiceParseFamilyEditorAndArchivedCar(t *testing.T) {
	t.Parallel()
	garage := openVoiceAPI(t, nil, "")
	api := garage.handler
	owner := loginAs(t, api, 111)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/voice/parse"
	grantCarEditor(t, garage, carID, 111, 222)
	editor := loginAs(t, api, 222)
	requireStatus(t, request(api, "POST", path, `{"text":"мойка 900"}`, editor), http.StatusOK)
	requireStatus(t, request(api, "POST", carPath(carID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", path, `{"text":"мойка 900"}`, owner), http.StatusForbidden)
}

func TestVoiceParseAudio(t *testing.T) {
	t.Parallel()
	audio := append([]byte{0x1A, 0x45, 0xDF, 0xA3}, []byte("fake-webm-audio")...)

	t.Run("local transcriber strips codec parameter", func(t *testing.T) {
		t.Parallel()
		var gotType string
		var gotData []byte
		engine := intake.NewEngine(nil, voiceTranscriberFunc(func(_ context.Context, data []byte, contentType string) (string, error) {
			gotType = contentType
			gotData = append([]byte(nil), data...)
			return "заправка 3400 52л пробег 91200 и мойка 900", nil
		}), nil)
		api := openVoiceAPI(t, engine, "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
		w := voiceMultipartRequest(t, api, path, owner, audio, "audio/webm;codecs=opus", "voice.webm", map[string]string{"useAi": "false"})
		body := response[voiceParseBody](t, w, http.StatusOK)
		if gotType != "audio/webm" || !bytes.Equal(gotData, audio) {
			t.Fatalf("transcriber got type=%q data=%q", gotType, gotData)
		}
		if body.Parser != "local" || body.Transcript != "заправка 3400 52л пробег 91200 и мойка 900" || len(body.Items) != 2 {
			t.Fatalf("response = %+v", body)
		}

		requireErrorCode(t, voiceMultipartRequest(t, api, path, owner, audio, "text/plain", "voice.txt", nil),
			http.StatusUnsupportedMediaType, "invalid_audio", "audio")
		requireErrorCode(t, voiceMultipartRequest(t, api, path, owner, []byte("<html>not audio</html>"), "audio/webm", "voice.webm", nil),
			http.StatusBadRequest, "validation_error", "audio")
		requireStatus(t, multipartRequest(t, api, path, owner, "file", "voice.webm", audio, nil), http.StatusBadRequest)
		requireStatus(t, voiceMultipartRequest(t, api, path, owner, make([]byte, domain.MaxAttachmentBytes+1), "audio/webm", "voice.webm", nil),
			http.StatusRequestEntityTooLarge)
	})

	t.Run("stt transcript strips nul bytes and caps runes", func(t *testing.T) {
		t.Parallel()
		engine := intake.NewEngine(nil, voiceTranscriberFunc(func(context.Context, []byte, string) (string, error) {
			return "мойка 900\x00", nil
		}), nil)
		api := openVoiceAPI(t, engine, "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
		body := response[voiceParseBody](t, voiceMultipartRequest(t, api, path, owner, audio, "audio/webm", "voice.webm", nil), http.StatusOK)
		if body.Transcript != "мойка 900" || len(body.Items) != 1 || body.Items[0].AmountKopecks != 90000 {
			t.Fatalf("response = %+v", body)
		}

		long := intake.NewEngine(nil, voiceTranscriberFunc(func(context.Context, []byte, string) (string, error) {
			return strings.Repeat("а", 1600), nil
		}), nil)
		longAPI := openVoiceAPI(t, long, "").handler
		longOwner := devLogin(t, longAPI)
		longPath := carPath(listCars(t, longAPI, longOwner)[0].ID) + "/voice/parse"
		got := response[voiceParseBody](t, voiceMultipartRequest(t, longAPI, longPath, longOwner, audio, "audio/webm", "voice.webm", nil), http.StatusOK)
		if len([]rune(got.Transcript)) != 1500 {
			t.Fatalf("transcript runes = %d", len([]rune(got.Transcript)))
		}
	})

	t.Run("multipart octet-stream falls back to audio extension", func(t *testing.T) {
		t.Parallel()
		engine := intake.NewEngine(nil, voiceTranscriberFunc(func(context.Context, []byte, string) (string, error) {
			return "мойка 900", nil
		}), nil)
		api := openVoiceAPI(t, engine, "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
		w := voiceMultipartRequest(t, api, path, owner, audio, "application/octet-stream", "voice.webm", nil)
		body := response[voiceParseBody](t, w, http.StatusOK)
		if len(body.Items) != 1 || body.Items[0].Category != domain.Wash || body.Items[0].AmountKopecks != 90000 {
			t.Fatalf("response = %+v", body)
		}
	})

	t.Run("unavailable transcription", func(t *testing.T) {
		t.Parallel()
		api := openVoiceAPI(t, intake.NewEngine(nil, nil, nil), "").handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
		w := voiceMultipartRequest(t, api, path, owner, audio, "audio/webm", "voice.webm", nil)
		requireErrorCode(t, w, http.StatusServiceUnavailable, "voice_unavailable", "")
	})

	t.Run("external stt requires matching consent", func(t *testing.T) {
		t.Parallel()
		var calls atomic.Int32
		service := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			call := calls.Add(1)
			if r.URL.Path != "/audio/transcriptions" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer test-key" {
				t.Errorf("transcription request mismatch: %s %s", r.Method, r.URL.Path)
			}
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Errorf("parse transcription form: %v", err)
			} else if file, header, err := r.FormFile("file"); err != nil {
				t.Errorf("missing audio file: %v", err)
			} else {
				defer file.Close()
				if mediaType, _, err := mime.ParseMediaType(header.Header.Get("Content-Type")); err != nil || mediaType != "audio/webm" {
					t.Errorf("provider media type = %q, err = %v", header.Header.Get("Content-Type"), err)
				}
			}
			if call == 2 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			_, _ = io.WriteString(w, `{"text":"мойка 900"}`)
		}))
		defer service.Close()
		remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{HTTPClient: service.Client(), BaseURL: service.URL, APIKey: "test-key", TranscribeModel: "whisper-1"})
		if err != nil {
			t.Fatal(err)
		}
		engine := intake.NewEngine(nil, nil, remote)
		_, consent := engine.VoiceDisclosure()
		garage := openVoiceAPI(t, engine, "")
		api := garage.handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"

		requireErrorCode(t, voiceMultipartRequest(t, api, path, owner, audio, "audio/webm;codecs=opus", "voice.webm", nil),
			http.StatusConflict, "voice_consent_required", "")
		requireErrorCode(t, voiceMultipartRequest(t, api, path, owner, audio, "audio/webm;codecs=opus", "voice.webm", map[string]string{"consentKey": "wrong"}),
			http.StatusConflict, "voice_consent_required", "")
		if calls.Load() != 0 {
			t.Fatalf("external provider called without consent: %d", calls.Load())
		}
		w := voiceMultipartRequest(t, api, path, owner, audio, "audio/webm;codecs=opus", "voice.webm", map[string]string{"consentKey": consent})
		body := response[voiceParseBody](t, w, http.StatusOK)
		if calls.Load() != 1 || body.Parser != "local" || body.Transcript != "мойка 900" || len(body.Items) != 1 ||
			body.Items[0].Category != domain.Wash || body.Items[0].AmountKopecks != 90000 {
			t.Fatalf("calls=%d response=%+v", calls.Load(), body)
		}
		w = voiceMultipartRequest(t, api, path, owner, audio, "audio/webm", "voice.webm", map[string]string{"consentKey": consent})
		requireErrorCode(t, w, http.StatusServiceUnavailable, "voice_transcription_failed", "")
		var okCount, errorCount int
		err = garage.db.DB.QueryRowContext(t.Context(), `
			SELECT COUNT(CASE WHEN status = 'ok' THEN 1 END), COUNT(CASE WHEN status = 'error' THEN 1 END)
			FROM ai_call_metrics WHERE feature = 'voice_transcribe' AND model = 'whisper-1'`).Scan(&okCount, &errorCount)
		if err != nil || okCount != 1 || errorCount != 1 {
			t.Fatalf("external voice metrics: ok=%d, error=%d, err=%v", okCount, errorCount, err)
		}
	})
}

func TestVoiceParseWithAIParser(t *testing.T) {
	t.Parallel()
	today := time.Now().Format(time.DateOnly)

	t.Run("structured success and odometer warning", func(t *testing.T) {
		t.Parallel()
		var calls atomic.Int32
		service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			if r.URL.Path != "/v1/chat/completions" || r.Method != http.MethodPost ||
				r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("Cookie") != "" {
				t.Errorf("provider request mismatch")
			}
			raw, _ := io.ReadAll(r.Body)
			var payload struct {
				Model    string
				Store    *bool
				Messages []struct{ Role, Content string }
			}
			if err := json.Unmarshal(raw, &payload); err != nil {
				t.Errorf("decode payload: %v", err)
			}
			if payload.Model != "test-model" || payload.Store == nil || *payload.Store || len(payload.Messages) != 2 ||
				payload.Messages[0].Role != "system" || payload.Messages[1].Role != "user" {
				t.Errorf("unexpected payload: %s", raw)
			}
			user := payload.Messages[1].Content
			for _, want := range []string{"заправка 3400", today, "95000", "parking", "insurance"} {
				if !strings.Contains(user, want) {
					t.Errorf("prompt missing %q: %s", want, user)
				}
			}
			content := "```json\n" + `{"items":[` +
				`{"category":"fuel","amountKopecks":340000,"litersMl":52000,"odometerKm":91200,"fullTank":true,"date":"` + today + `","comment":"заправка"},` +
				`{"category":"wash","amountKopecks":90000,"fullTank":false,"date":"","comment":"мойка"}` +
				`]}` + "\n```"
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{"message": map[string]string{"content": content}}},
			})
		}))
		defer service.Close()

		garage := openVoiceAPI(t, nil, service.URL)
		api := garage.handler
		owner := devLogin(t, api)
		carID := listCars(t, api, owner)[0].ID
		requireStatus(t, request(api, "POST", carPath(carID)+"/odometer",
			fmt.Sprintf(`{"odometerKm":95000,"recordedDate":%q}`, today), owner), http.StatusCreated)
		path := carPath(carID) + "/voice/parse"
		body := response[voiceParseBody](t, request(api, "POST", path,
			`{"text":"заправка 3400 52л пробег 91200 и мойка 900","useAi":true}`, owner), http.StatusOK)
		if calls.Load() != 1 || body.Parser != "ai" || len(body.Items) != 2 || len(body.Warnings) != 0 {
			t.Fatalf("calls=%d response=%+v", calls.Load(), body)
		}
		fuel, wash := body.Items[0], body.Items[1]
		if fuel.Category != domain.Fuel || fuel.AmountKopecks != 340000 || fuel.LitersML == nil || *fuel.LitersML != 52000 ||
			fuel.OdometerKm == nil || *fuel.OdometerKm != 91200 || !fuel.FullTank || fuel.Date != today || fuel.Comment != "заправка" ||
			len(fuel.Warnings) != 1 || fuel.Warnings[0] != "Пробег меньше последнего записанного" {
			t.Fatalf("fuel = %+v", fuel)
		}
		if wash.Category != domain.Wash || wash.AmountKopecks != 90000 || wash.Date != today || wash.FullTank || len(wash.Warnings) != 0 {
			t.Fatalf("wash = %+v", wash)
		}
	})

	t.Run("fallback on ai errors and invalid output", func(t *testing.T) {
		t.Parallel()
		future := time.Now().AddDate(0, 0, 5).Format(time.DateOnly)
		cases := []struct {
			name    string
			handler http.HandlerFunc
		}{
			{"http 500", func(w http.ResponseWriter, _ *http.Request) {
				http.Error(w, "secret-provider-token", http.StatusInternalServerError)
			}},
			{"malformed body", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, "not json")
			}},
			{"malformed content", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"not json"}}]}`)
			}},
			{"invalid category", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"{\"items\":[{\"category\":\"bogus\",\"amountKopecks\":100}]}"}}]}`)
			}},
			{"non-positive amount", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"{\"items\":[{\"category\":\"fuel\",\"amountKopecks\":0}]}"}}]}`)
			}},
			{"future date", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"{\"items\":[{\"category\":\"fuel\",\"amountKopecks\":100,\"date\":\"`+future+`\"}]}"}}]}`)
			}},
			{"empty items", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"{\"items\":[]}"}}]}`)
			}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				t.Parallel()
				service := httptest.NewServer(tc.handler)
				defer service.Close()
				api := openVoiceAPI(t, nil, service.URL).handler
				owner := devLogin(t, api)
				path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
				w := request(api, "POST", path, `{"text":"заправка 3400 52л пробег 91200 и мойка 900","useAi":true}`, owner)
				body := response[voiceParseBody](t, w, http.StatusOK)
				if body.Parser != "local" || len(body.Items) != 2 || len(body.Warnings) != 0 {
					t.Fatalf("fallback response = %+v", body)
				}
				if strings.Contains(w.Body.String(), "secret-provider-token") {
					t.Fatal("provider error leaked")
				}
			})
		}
	})

	t.Run("audio upload ignores useAi and parses locally", func(t *testing.T) {
		t.Parallel()
		var calls atomic.Int32
		service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			calls.Add(1)
			http.Error(w, "should not be called", 500)
		}))
		defer service.Close()
		engine := intake.NewEngine(nil, voiceTranscriberFunc(func(context.Context, []byte, string) (string, error) {
			return "мойка 900", nil
		}), nil)
		api := openVoiceAPI(t, engine, service.URL).handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"
		audio := append([]byte{0x1A, 0x45, 0xDF, 0xA3}, []byte("fake-webm-audio")...)
		body := response[voiceParseBody](t, voiceMultipartRequest(t, api, path, owner, audio, "audio/webm", "voice.webm", map[string]string{"useAi": "true"}), http.StatusOK)
		if body.Parser != "local" || len(body.Items) != 1 || body.Items[0].Category != domain.Wash || body.Items[0].AmountKopecks != 90000 {
			t.Fatalf("response = %+v", body)
		}
		if calls.Load() != 0 {
			t.Fatalf("provider called %d times", calls.Load())
		}
	})

	t.Run("pii guard and useAi false skip provider", func(t *testing.T) {
		t.Parallel()
		var calls atomic.Int32
		service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			calls.Add(1)
			http.Error(w, "should not be called", 500)
		}))
		defer service.Close()
		api := openVoiceAPI(t, nil, service.URL).handler
		owner := devLogin(t, api)
		path := carPath(listCars(t, api, owner)[0].ID) + "/voice/parse"

		pii := response[voiceParseBody](t, request(api, "POST", path,
			`{"text":"заправка 3400 52л пробег 91200 WBA5V71000A123456 и мойка 900","useAi":true}`, owner), http.StatusOK)
		if pii.Parser != "local" || len(pii.Items) != 2 {
			t.Fatalf("pii response = %+v", pii)
		}
		local := response[voiceParseBody](t, request(api, "POST", path,
			`{"text":"заправка 3400 52л пробег 91200 и мойка 900","useAi":false}`, owner), http.StatusOK)
		if local.Parser != "local" || len(local.Items) != 2 {
			t.Fatalf("local response = %+v", local)
		}
		if calls.Load() != 0 {
			t.Fatalf("provider called %d times", calls.Load())
		}
	})
}
