package ai

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestAudioTranscriberRejectsUnsafeEndpoints(t *testing.T) {
	t.Parallel()
	for _, base := range []string{
		"http://provider.example/v1",
		"http://127.0.0.1/v1",
		"https://127.0.0.1/v1",
		"https://192.168.1.3/v1",
		"https://169.254.169.254/v1",
		"https://person:secret@provider.example/v1",
		"https://provider.example/v1?secret=unknown",
		"https://provider.example/v1#fragment",
	} {
		if _, err := NewAudioTranscriber(TranscribeConfig{BaseURL: base}); err == nil {
			t.Errorf("accepted %q", base)
		}
	}
}

func TestAudioTranscriberDoesNotFollowRedirects(t *testing.T) {
	t.Parallel()
	var initial, redirected atomic.Int32
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		initial.Add(1)
		w.Header().Set("Location", target.URL)
		w.WriteHeader(http.StatusTemporaryRedirect)
		_, _ = io.WriteString(w, "PERSONAL-MARKER")
	}))
	defer provider.Close()

	remote, err := NewAudioTranscriber(TranscribeConfig{BaseURL: provider.URL, TranscribeModel: "whisper-1", HTTPClient: provider.Client()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := remote.TranscribeExternal(t.Context(), []byte("audio"), "audio/ogg", nil); err == nil ||
		!strings.Contains(err.Error(), "307") || strings.Contains(err.Error(), "PERSONAL-MARKER") {
		t.Fatalf("unexpected provider error: %v", err)
	}
	if initial.Load() != 1 || redirected.Load() != 0 {
		t.Fatalf("provider requests = %d, redirected requests = %d", initial.Load(), redirected.Load())
	}
}

func TestAudioTranscriberMultipartAndMetrics(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" || r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("unexpected provider request: %s %s", r.Method, r.URL.Path)
		}
		if err := r.ParseMultipartForm(1024); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if form := r.MultipartForm; len(form.Value) != 1 || r.FormValue("model") != "whisper-1" || len(form.File) != 1 {
			t.Errorf("unexpected multipart form: %+v", form.Value)
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		defer file.Close()
		data, err := io.ReadAll(file)
		if err != nil || string(data) != "audio" || header.Filename != "voice.ogg" || header.Header.Get("Content-Type") != "audio/ogg" {
			t.Errorf("unexpected audio part: %q, %+v, %v", data, header, err)
		}
		if calls.Load() == 2 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = io.WriteString(w, `{"text":"  мойка 900  "}`)
	}))
	defer provider.Close()
	cfg := TranscribeConfig{
		BaseURL: provider.URL + "/v1/", APIKey: "test-key", TranscribeModel: "whisper-1", HTTPClient: provider.Client(),
	}
	remote, err := NewAudioTranscriber(cfg)
	if err != nil {
		t.Fatal(err)
	}
	host, consent := remote.VoiceDisclosure()
	if !remote.Configured() || host != strings.TrimPrefix(provider.URL, "https://") || consent == "" {
		t.Fatalf("voice disclosure = %q, %q", host, consent)
	}
	var statuses []domain.AICallStatus
	record := func(ctx context.Context, feature, model, providerHost string, status domain.AICallStatus, latency int64) {
		if ctx != t.Context() || feature != "voice_transcribe" || model != "whisper-1" || providerHost != "127.0.0.1" || latency < 0 {
			t.Errorf("unexpected metric: %s, %s, %s, %v, %d", feature, model, providerHost, status, latency)
		}
		statuses = append(statuses, status)
	}
	for _, input := range []struct {
		audio []byte
		mime  string
	}{
		{nil, "audio/ogg"},
		{make([]byte, domain.MaxAttachmentBytes+1), "audio/ogg"},
		{[]byte("audio"), "text/plain"},
		{[]byte("audio"), "audio/ogg;broken"},
	} {
		if _, err := remote.TranscribeExternal(t.Context(), input.audio, input.mime, record); err == nil {
			t.Errorf("accepted %d bytes of %q", len(input.audio), input.mime)
		}
	}
	if calls.Load() != 0 || len(statuses) != 0 {
		t.Fatal("invalid audio reached the provider or produced a metric")
	}

	audio := []byte("audio")
	if text, err := remote.TranscribeExternal(t.Context(), audio, "audio/ogg; codecs=opus", record); text != "мойка 900" || err != nil {
		t.Fatalf("transcription = %q, %v", text, err)
	}
	if _, err := remote.TranscribeExternal(t.Context(), audio, "audio/ogg", record); err == nil || !strings.Contains(err.Error(), "503") {
		t.Fatalf("provider error = %v", err)
	}
	if len(statuses) != 2 || statuses[0] != domain.AIStatusOK || statuses[1] != domain.AIStatusError {
		t.Fatalf("metric statuses = %v", statuses)
	}
}

func TestAudioTranscriberDefaultConfiguration(t *testing.T) {
	t.Parallel()
	remote, err := NewAudioTranscriber(TranscribeConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if remote.Configured() || remote.baseURL != "https://api.openai.com/v1" || remote.client.Timeout != 90*time.Second {
		t.Fatalf("unexpected default transcription configuration")
	}
}
