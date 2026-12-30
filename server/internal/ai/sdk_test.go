package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type recordingQuota struct {
	mu       sync.Mutex
	reserves int
	refunds  int
}

func (q *recordingQuota) ReserveAIQuota(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, int, string) (bool, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.reserves++
	return true, nil
}

func (q *recordingQuota) RefundAIQuota(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, string) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.refunds++
	return nil
}

func (q *recordingQuota) AIQuotaStatus(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, int) (domain.AIQuotaState, error) {
	return domain.AIQuotaState{}, nil
}

func (q *recordingQuota) counts() (int, int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.reserves, q.refunds
}

func newSDKTestService(t *testing.T, serverURL string, quota QuotaStore) *Service {
	t.Helper()
	return New(Config{
		BaseURL: serverURL + "/v1/", APIKey: "test-key",
		AssistantModel: "test-model", ImageModel: "gpt-image-1", ImageQuality: "medium",
	}, quota, scenarioMetrics{})
}

func callTestChat(ctx context.Context, service *Service) (int64, error) {
	spec := callSpec{feature: "test", model: "test-model", bucket: domain.AIQuotaText, timeout: 5 * time.Second}
	return service.chatText(ctx, Scope{UserID: 1, CarID: 2}, spec, "system", "user", 10, false, func(string) error { return nil })
}

func writeProviderError(w http.ResponseWriter, status int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = fmt.Fprint(w, `{"error":{"message":"upstream failure","type":"server_error","param":"","code":"upstream"}}`)
}

func TestChatStatusErrorsAttemptOnceAndMatchQuotaRefund(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		wantRefund bool
	}{
		{name: "500", status: http.StatusInternalServerError, wantRefund: true},
		{name: "429", status: http.StatusTooManyRequests, wantRefund: true},
		{name: "400", status: http.StatusBadRequest, wantRefund: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				writeProviderError(w, tc.status)
			}))
			defer server.Close()
			quota := &recordingQuota{}
			service := newSDKTestService(t, server.URL, quota)
			_, err := callTestChat(t.Context(), service)
			if !errors.Is(err, ErrUpstream) {
				t.Fatalf("error = %v, want ErrUpstream", err)
			}
			if got := requests.Load(); got != 1 {
				t.Fatalf("upstream attempts = %d, want 1", got)
			}
			reserves, refunds := quota.counts()
			if reserves != 1 {
				t.Fatalf("quota reserves = %d, want 1", reserves)
			}
			wantRefunds := 0
			if tc.wantRefund {
				wantRefunds = 1
			}
			if refunds != wantRefunds {
				t.Fatalf("quota refunds = %d, want %d", refunds, wantRefunds)
			}
		})
	}
}

func TestChatTruncatedBadRequestBodyDoesNotRefundQuota(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			t.Error("response writer does not support hijacking")
			return
		}
		conn, buf, err := hijacker.Hijack()
		if err != nil {
			t.Errorf("hijack: %v", err)
			return
		}
		_, _ = buf.WriteString("HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{\"error\":")
		_ = buf.Flush()
		_ = conn.Close()
	}))
	defer server.Close()
	quota := &recordingQuota{}
	service := newSDKTestService(t, server.URL, quota)
	_, err := callTestChat(t.Context(), service)
	if !errors.Is(err, ErrUpstream) {
		t.Fatalf("error = %v, want ErrUpstream", err)
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("upstream attempts = %d, want 1", got)
	}
	reserves, refunds := quota.counts()
	if reserves != 1 || refunds != 0 {
		t.Fatalf("quota counts = (%d reserves, %d refunds), want (1, 0)", reserves, refunds)
	}
}

func TestChatOversizedResponseFailsWithErrUpstreamAndRefundsQuota(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, strings.Repeat("a", 70<<10))
	}))
	defer server.Close()
	quota := &recordingQuota{}
	service := newSDKTestService(t, server.URL, quota)
	_, err := callTestChat(t.Context(), service)
	if !errors.Is(err, ErrUpstream) {
		t.Fatalf("error = %v, want ErrUpstream", err)
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("upstream attempts = %d, want 1", got)
	}
	if _, refunds := quota.counts(); refunds != 1 {
		t.Fatalf("quota refunds = %d, want 1", refunds)
	}
}

func testVisiblePNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	for y := 0; y < 2; y++ {
		for x := 0; x < 2; x++ {
			img.Set(x, y, color.RGBA{R: 10, G: 20, B: 30, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestImageEditMultipartRequestViaSDK(t *testing.T) {
	inputPNG := testVisiblePNG(t)
	outputPNG := testVisiblePNG(t)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/v1/images/edits" {
			t.Errorf("request = %s %s, want POST /v1/images/edits", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-key" {
			t.Errorf("Authorization = %q, want Bearer test-key", got)
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Errorf("parse multipart: %v", err)
			writeProviderError(w, http.StatusBadRequest)
			return
		}
		field := func(name string) string {
			values := r.MultipartForm.Value[name]
			if len(values) == 0 {
				return ""
			}
			return values[0]
		}
		wantFields := map[string]string{
			"model": "gpt-image-1", "prompt": studioPrompt, "background": "transparent",
			"output_format": "png", "size": "1536x1024", "quality": "medium", "store": "false",
		}
		for name, want := range wantFields {
			if got := field(name); got != want {
				t.Errorf("form field %q = %q, want %q", name, got, want)
			}
		}
		files := r.MultipartForm.File["image"]
		if len(files) != 1 {
			t.Errorf("image files = %d, want 1", len(files))
		} else {
			file, err := files[0].Open()
			if err != nil {
				t.Errorf("open image part: %v", err)
			} else {
				raw := new(bytes.Buffer)
				_, _ = raw.ReadFrom(file)
				_ = file.Close()
				if files[0].Filename != "car.png" {
					t.Errorf("image filename = %q, want car.png", files[0].Filename)
				}
				if contentType := files[0].Header.Get("Content-Type"); contentType != "image/png" {
					t.Errorf("image content type = %q, want image/png", contentType)
				}
				if !bytes.Equal(raw.Bytes(), inputPNG) {
					t.Errorf("image part bytes = %d, want %d", raw.Len(), len(inputPNG))
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"created": 1,
			"data":    []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString(outputPNG)}},
			"usage":   map[string]any{"input_tokens": 5, "output_tokens": 7},
		})
	}))
	defer server.Close()
	quota := &recordingQuota{}
	service := newSDKTestService(t, server.URL, quota)
	result, id, err := service.GenerateStudioCover(t.Context(), Scope{UserID: 1, CarID: 2}, inputPNG, "image/png")
	if err != nil {
		t.Fatalf("GenerateStudioCover error = %v", err)
	}
	if requests.Load() != 1 {
		t.Fatalf("upstream attempts = %d, want 1", requests.Load())
	}
	if !bytes.Equal(result, outputPNG) {
		t.Fatalf("result PNG = %d bytes, want %d", len(result), len(outputPNG))
	}
	if id <= 0 {
		t.Fatalf("metric id = %d, want > 0", id)
	}
	reserves, refunds := quota.counts()
	if reserves != 1 || refunds != 0 {
		t.Fatalf("quota counts = (%d reserves, %d refunds), want (1, 0)", reserves, refunds)
	}
}

type structuredCase struct {
	name    string
	content string
	invoke  func(*Service) error
}

func structuredCases(png []byte) []structuredCase {
	scope := Scope{UserID: 1, CarID: 2}
	return []structuredCase{
		{
			name:    "voice",
			content: `{"items":[{"category":"fuel","amountKopecks":1000,"litersMl":null,"odometerKm":null,"fullTank":false,"date":"","place":"","comment":"заправка"}]}`,
			invoke: func(s *Service) error {
				_, err := s.ParseVoiceExpenses(context.Background(), scope, "заправил 1000 рублей", 0, "2026-12-30")
				return err
			},
		},
		{
			name:    "receipt_text",
			content: `{"category":"fuel","amountKopecks":1000,"litersMl":null,"odometerKm":null,"date":null,"comment":"","warnings":[]}`,
			invoke: func(s *Service) error {
				_, _, err := s.ParseReceiptText(context.Background(), scope, ReceiptAIInput{Text: "чек заправка 1000", Today: "2026-12-30"})
				return err
			},
		},
		{
			name:    "receipt_vision",
			content: `{"category":"fuel","amountKopecks":1000,"litersMl":null,"odometerKm":null,"date":null,"comment":"","warnings":[]}`,
			invoke: func(s *Service) error {
				_, _, err := s.ParseReceiptImage(context.Background(), scope, ReceiptImageInput{Photo: bytes.NewReader(png), Today: "2026-12-30"})
				return err
			},
		},
		{
			name:    "estimate_text",
			content: `{"date":"","odometerKm":null,"totalKopecks":null,"items":[{"kind":"work","name":"Замена масла","sku":"","quantity":null,"amountKopecks":1000,"operationCode":"","zone":""}],"warnings":[]}`,
			invoke: func(s *Service) error {
				_, _, err := s.ParseEstimateText(context.Background(), scope, EstimateParseInput{OCRText: "Замена масла 1000", CarLabel: "BMW X5"})
				return err
			},
		},
		{
			name:    "estimate_vision",
			content: `{"date":"","odometerKm":null,"totalKopecks":null,"items":[{"kind":"work","name":"Замена масла","sku":"","quantity":null,"amountKopecks":1000,"operationCode":"","zone":""}],"warnings":[]}`,
			invoke: func(s *Service) error {
				_, _, err := s.ParseEstimateImage(context.Background(), scope, EstimateImageInput{Photo: bytes.NewReader(png)})
				return err
			},
		},
		{
			name:    "odometer_vision",
			content: `{"odometerKm":12345,"unit":"km","confidence":"high","warning":""}`,
			invoke: func(s *Service) error {
				_, _, err := s.ParseOdometerImage(context.Background(), scope, OdometerImageInput{Photo: bytes.NewReader(png)})
				return err
			},
		},
	}
}

func runStructuredCases(t *testing.T, flag *bool, wantSchema bool) {
	t.Helper()
	png := testVisiblePNG(t)
	for _, tc := range structuredCases(png) {
		t.Run(tc.name, func(t *testing.T) {
			var body []byte
			response, _ := json.Marshal(map[string]any{
				"choices": []map[string]any{{"message": map[string]any{"content": tc.content}}},
			})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ = io.ReadAll(r.Body)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write(response)
			}))
			defer server.Close()
			service := New(Config{
				BaseURL: server.URL + "/v1/", APIKey: "test-key",
				AssistantModel: "test-model", VisionModel: "test-vision-model",
				ImageModel: "gpt-image-1", ImageQuality: "medium",
				StructuredOutputs: flag,
			}, &recordingQuota{}, scenarioMetrics{})
			if err := tc.invoke(service); err != nil {
				t.Fatalf("invoke error = %v", err)
			}
			var request struct {
				ResponseFormat struct {
					Type       string `json:"type"`
					JSONSchema *struct {
						Name   string `json:"name"`
						Strict bool   `json:"strict"`
						Schema struct {
							AdditionalProperties *bool `json:"additionalProperties"`
						} `json:"schema"`
					} `json:"json_schema"`
				} `json:"response_format"`
			}
			if err := json.Unmarshal(body, &request); err != nil {
				t.Fatalf("decode request: %v", err)
			}
			if wantSchema {
				if request.ResponseFormat.Type != "json_schema" {
					t.Fatalf("response_format.type = %q, want json_schema", request.ResponseFormat.Type)
				}
				js := request.ResponseFormat.JSONSchema
				if js == nil || !js.Strict {
					t.Fatalf("json_schema = %+v, want strict true", js)
				}
				if js.Schema.AdditionalProperties == nil || *js.Schema.AdditionalProperties {
					t.Fatalf("schema.additionalProperties = %v, want false", js.Schema.AdditionalProperties)
				}
			} else {
				if request.ResponseFormat.Type != "json_object" {
					t.Fatalf("response_format.type = %q, want json_object", request.ResponseFormat.Type)
				}
				if request.ResponseFormat.JSONSchema != nil {
					t.Fatalf("json_schema present with json_object fallback")
				}
			}
		})
	}
}

func TestStructuredOutputsJSONSchema(t *testing.T) {
	enabled := true
	runStructuredCases(t, &enabled, true)
}

func TestStructuredOutputsDefaultsToJSONObjectForNonOpenAIHost(t *testing.T) {
	runStructuredCases(t, nil, false)
}
