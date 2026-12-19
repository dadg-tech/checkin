package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type unreadRecognitionBody struct{ t *testing.T }

func (b unreadRecognitionBody) Read([]byte) (int, error) {
	b.t.Fatal("recognition read the body before acquiring a slot")
	return 0, nil
}

func (unreadRecognitionBody) Close() error { return nil }

func TestRecognitionRejectsBeforeReadingBody(t *testing.T) {
	t.Parallel()
	a := API{recognitionSlots: make(chan struct{}, maxDocumentRecognitions)}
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
