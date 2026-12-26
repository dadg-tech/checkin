package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/storetest"
)

type unreadRecognitionBody struct{ t *testing.T }

func (b unreadRecognitionBody) Read([]byte) (int, error) {
	b.t.Fatal("recognition read the body before acquiring a slot")
	return 0, nil
}

func (unreadRecognitionBody) Close() error { return nil }

func TestRecognitionRejectsBeforeReadingBody(t *testing.T) {
	t.Parallel()
	a := &financeAPI{aiAccess: &aiAccess{recognitionSlots: make(chan struct{}, maxDocumentRecognitions)}}
	for range maxDocumentRecognitions {
		if !a.takeRecognitionSlot() {
			t.Fatal("could not fill recognition slots")
		}
	}
	for _, tc := range []struct {
		handler           http.HandlerFunc
		contentType, code string
	}{
		{a.recognizeReceipt, "multipart/form-data; boundary=test", "receipt_ocr_busy"},
		{a.recognizeEstimate, "multipart/form-data; boundary=test", "estimate_busy"},
		{a.recognizeEstimate, "application/json", "estimate_busy"},
	} {
		req := httptest.NewRequest(http.MethodPost, "/", unreadRecognitionBody{t})
		req.Header.Set("Content-Type", tc.contentType)
		w := httptest.NewRecorder()
		tc.handler(w, req)
		if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), tc.code) {
			t.Fatalf("got %d %s, want 503 %s", w.Code, w.Body.String(), tc.code)
		}
	}
}

type blockingRecognitionBody struct {
	started chan<- struct{}
	release <-chan struct{}
	once    sync.Once
}

func (b *blockingRecognitionBody) Read([]byte) (int, error) {
	b.once.Do(func() { b.started <- struct{}{} })
	<-b.release
	return 0, io.EOF
}

func (*blockingRecognitionBody) Close() error { return nil }

func TestRecognitionSlotsSharedAcrossFinanceAndVisionRoutes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "route.sqlite"))
	identity := auth.New(db, auth.Config{DevBypass: true})
	t.Cleanup(identity.Close)
	settings := map[string]string{
		"OPENAI_BASE_URL":            "http://127.0.0.1:1/v1/",
		"OPENAI_API_KEY":             "test-key",
		"OPENAI_STUDIO_VISION_MODEL": "vision-test",
	}
	api := New(db, identity, Config{
		DataDir:   t.TempDir(),
		OpenAIEnv: func(key string) string { return settings[key] },
	})

	login := httptest.NewRecorder()
	api.ServeHTTP(login, httptest.NewRequest(http.MethodPost, "/api/v1/auth/dev-login", strings.NewReader("")))
	if login.Code != http.StatusOK {
		t.Fatalf("dev-login: %d %s", login.Code, login.Body.String())
	}
	var cookie *http.Cookie
	for _, c := range login.Result().Cookies() {
		if c.Name == "checkin_session" || c.Name == "__Host-checkin_session" {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatal("missing session cookie")
	}
	if err := db.GrantWhitelist(ctx, 123456789); err != nil {
		t.Fatal(err)
	}
	carsResp := httptest.NewRecorder()
	carsReq := httptest.NewRequest(http.MethodGet, "/api/v1/cars", nil)
	carsReq.AddCookie(cookie)
	api.ServeHTTP(carsResp, carsReq)
	if carsResp.Code != http.StatusOK {
		t.Fatalf("list cars: %d %s", carsResp.Code, carsResp.Body.String())
	}
	var cars struct {
		Cars []domain.CarOption `json:"cars"`
	}
	if err := json.Unmarshal(carsResp.Body.Bytes(), &cars); err != nil || len(cars.Cars) == 0 {
		t.Fatalf("decode cars: %v %s", err, carsResp.Body.String())
	}
	carBase := fmt.Sprintf("/api/v1/cars/%d", cars.Cars[0].ID)

	started := make(chan struct{}, maxDocumentRecognitions)
	release := make(chan struct{})
	var wg sync.WaitGroup
	for range maxDocumentRecognitions {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodPost, carBase+"/estimates/recognize",
				&blockingRecognitionBody{started: started, release: release})
			req.Header.Set("Content-Type", "multipart/form-data; boundary=test")
			req.AddCookie(cookie)
			api.ServeHTTP(httptest.NewRecorder(), req)
		}()
	}
	defer func() {
		close(release)
		wg.Wait()
	}()
	for range maxDocumentRecognitions {
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("recognition capacity request did not start reading")
		}
	}

	for _, tc := range []struct {
		path   string
		status int
		code   string
	}{
		{carBase + "/estimates/recognize-vision", http.StatusTooManyRequests, "ai_busy"},
		{carBase + "/odometer/recognize-vision", http.StatusTooManyRequests, "ai_busy"},
		{carBase + "/receipts/recognize", http.StatusServiceUnavailable, "receipt_ocr_busy"},
		{carBase + "/estimates/recognize", http.StatusServiceUnavailable, "estimate_busy"},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, unreadRecognitionBody{t})
		req.Header.Set("Content-Type", "multipart/form-data; boundary=test")
		req.AddCookie(cookie)
		w := httptest.NewRecorder()
		api.ServeHTTP(w, req)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.code) {
			t.Fatalf("%s: got %d %s, want %d %s", tc.path, w.Code, w.Body.String(), tc.status, tc.code)
		}
	}
}
