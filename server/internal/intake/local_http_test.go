package intake

import (
	"bytes"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/domain"
)

func oggAudio() []byte {
	return append([]byte("OggS"), bytes.Repeat([]byte{0x01}, 64)...)
}

func TestLocalHTTPTranscriberRejectsNonLoopbackHosts(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{
		"https://api.openai.com/v1/audio/transcriptions",
		"http://api.openai.com/v1/audio/transcriptions",
		"http://10.0.0.5:8081/v1/audio/transcriptions",
		"http://192.168.1.10:8081/v1/audio/transcriptions",
		"http://localhost.evil.example:8081/v1/audio/transcriptions",
		"https://127.0.0.1.evil.example/v1/audio/transcriptions",
		"http://user:pass@127.0.0.1:8081/v1/audio/transcriptions",
		"http://127.0.0.2:8081/v1/audio/transcriptions",
		"http://[::ffff:127.0.0.1]:8081/v1/audio/transcriptions",
		"http://127.0.0.1:8081/v1/audio/transcriptions?remote=1",
		"ftp://127.0.0.1/v1/audio/transcriptions",
	} {
		if _, err := NewLocalHTTPTranscriber(raw, nil); err == nil {
			t.Errorf("accepted non-loopback URL %s", raw)
		}
	}
	for _, raw := range []string{
		"http://127.0.0.1:8081/v1/audio/transcriptions",
		"http://localhost:8081/v1/audio/transcriptions",
		"http://[::1]:8081/v1/audio/transcriptions",
		"https://127.0.0.1:8443/v1/audio/transcriptions",
	} {
		if _, err := NewLocalHTTPTranscriber(raw, nil); err != nil {
			t.Errorf("rejected loopback URL %s: %v", raw, err)
		}
	}
}

func TestLocalHTTPTranscriberSendsMultipartFile(t *testing.T) {
	t.Parallel()
	audio := oggAudio()
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mediaType != "multipart/form-data" {
			t.Errorf("content type = %q, err = %v", r.Header.Get("Content-Type"), err)
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Errorf("parse multipart: %v", err)
		} else {
			if got := r.FormValue("language"); got != "ru" {
				t.Errorf("language = %q", got)
			}
			file, header, err := r.FormFile("file")
			if err != nil {
				t.Errorf("missing file field: %v", err)
			} else {
				defer file.Close()
				if header.Filename != "voice.ogg" {
					t.Errorf("filename = %q", header.Filename)
				}
				if got := header.Header.Get("Content-Type"); !strings.HasPrefix(got, "audio/ogg") {
					t.Errorf("file content type = %q", got)
				}
				data, err := io.ReadAll(file)
				if err != nil || !bytes.Equal(data, audio) {
					t.Errorf("file payload mismatch: len=%d, err=%v", len(data), err)
				}
			}
		}
		_, _ = io.WriteString(w, `{"text":"  мойка 900  "}`)
	}))
	defer service.Close()

	local, err := NewLocalHTTPTranscriber(service.URL+"/v1/audio/transcriptions", service.Client())
	if err != nil {
		t.Fatal(err)
	}
	text, err := local.Transcribe(t.Context(), audio, "audio/ogg; codecs=opus")
	if err != nil {
		t.Fatal(err)
	}
	if text != "мойка 900" {
		t.Fatalf("text = %q", text)
	}
}

func TestLocalHTTPTranscriberRejectsInvalidAudio(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		_, _ = io.WriteString(w, `{"text":"не должно случиться"}`)
	}))
	defer service.Close()
	local, err := NewLocalHTTPTranscriber(service.URL, service.Client())
	if err != nil {
		t.Fatal(err)
	}

	oversized := make([]byte, domain.MaxAttachmentBytes+1)
	oversized[0], oversized[1], oversized[2], oversized[3] = 'O', 'g', 'g', 'S'
	cases := []struct {
		name        string
		data        []byte
		contentType string
	}{
		{"empty", nil, "audio/ogg"},
		{"invalid magic bytes", []byte("not an ogg stream"), "audio/ogg"},
		{"mismatched container", []byte("RIFF\x00\x00\x00\x00WAVE"), "audio/ogg"},
		{"unsupported mime", oggAudio(), "audio/aac"},
		{"oversized", oversized, "audio/ogg"},
	}
	for _, tc := range cases {
		if _, err := local.Transcribe(t.Context(), tc.data, tc.contentType); err == nil {
			t.Errorf("%s: accepted invalid audio", tc.name)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("service called %d times for invalid audio", calls.Load())
	}
}

func TestLocalHTTPTranscriberResponseHandling(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"non-2xx", http.StatusServiceUnavailable, `{"text":"ignored"}`},
		{"empty text", http.StatusOK, `{"text":"   "}`},
		{"invalid json", http.StatusOK, `not json`},
		{"oversized response", http.StatusOK, `{"text":"` + strings.Repeat("а", maxLocalTranscriptionResponseBytes) + `"}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer service.Close()
			local, err := NewLocalHTTPTranscriber(service.URL, service.Client())
			if err != nil {
				t.Fatal(err)
			}
			if _, err := local.Transcribe(t.Context(), oggAudio(), "audio/ogg"); err == nil {
				t.Fatal("accepted invalid response")
			}
		})
	}
}

func TestLocalHTTPTranscriberDoesNotFollowRedirects(t *testing.T) {
	t.Parallel()
	var targetCalls atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		targetCalls.Add(1)
		_, _ = io.WriteString(w, `{"text":"redirected"}`)
	}))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	local, err := NewLocalHTTPTranscriber(redirect.URL, redirect.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := local.Transcribe(t.Context(), oggAudio(), "audio/ogg"); err == nil {
		t.Fatal("followed redirect")
	}
	if targetCalls.Load() != 0 {
		t.Fatalf("redirect target called %d times", targetCalls.Load())
	}
}

func TestLocalVoiceTakesPriorityWithoutExternalConsent(t *testing.T) {
	t.Parallel()
	var localCalls, remoteCalls atomic.Int32
	localService := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		localCalls.Add(1)
		_, _ = io.WriteString(w, `{"text":"залил 45 литров"}`)
	}))
	defer localService.Close()
	remoteService := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		remoteCalls.Add(1)
		_, _ = io.WriteString(w, `{"text":"remote"}`)
	}))
	defer remoteService.Close()

	local, err := NewLocalHTTPTranscriber(localService.URL, localService.Client())
	if err != nil {
		t.Fatal(err)
	}
	remote, err := NewOpenAI(OpenAIConfig{
		BaseURL: remoteService.URL, TranscribeModel: "whisper-1", HTTPClient: remoteService.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	engine := NewEngine(nil, local, remote)
	host, consentKey := engine.VoiceDisclosure()
	if host != "" || consentKey != "" {
		t.Fatalf("voice disclosure = %q, %q; want empty", host, consentKey)
	}
	text, err := engine.TranscribeVoice(t.Context(), oggAudio(), "audio/ogg", "")
	if err != nil {
		t.Fatal(err)
	}
	if text != "залил 45 литров" || localCalls.Load() != 1 || remoteCalls.Load() != 0 {
		t.Fatalf("text=%q local=%d remote=%d", text, localCalls.Load(), remoteCalls.Load())
	}
	if _, err := engine.TranscribeExternalVoice(t.Context(), "", oggAudio(), "audio/ogg", ""); err == nil {
		t.Fatal("external voice accepted missing consent")
	}
	if remoteCalls.Load() != 0 {
		t.Fatalf("remote called %d times", remoteCalls.Load())
	}
}
