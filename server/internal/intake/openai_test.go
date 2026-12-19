package intake

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestOpenAIRejectsInsecureExternalAddress(t *testing.T) {
	t.Parallel()
	for _, base := range []string{
		"http://provider.example/v1", "https://person:secret@provider.example/v1",
		"https://provider.example/v1?secret=unknown", "https://provider.example/v1#fragment",
	} {
		if _, err := NewOpenAI(OpenAIConfig{BaseURL: base}); err == nil {
			t.Errorf("accepted %s", base)
		}
	}
}

func TestExternalVoiceCannotSendWithoutConsentOrFollowRedirect(t *testing.T) {
	t.Parallel()
	var initial, redirected atomic.Int32
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		initial.Add(1)
		w.Header().Set("Location", target.URL)
		w.WriteHeader(http.StatusTemporaryRedirect)
		_, _ = w.Write([]byte("PERSONAL-MARKER"))
	}))
	defer provider.Close()
	remote, err := NewOpenAI(OpenAIConfig{BaseURL: provider.URL, TranscribeModel: "whisper-1", HTTPClient: provider.Client()})
	if err != nil {
		t.Fatal(err)
	}
	engine := NewEngine(nil, nil, remote)
	_, consent := engine.VoiceDisclosure()
	audio := []byte("audio")
	if _, err := engine.TranscribeVoice(t.Context(), audio, "audio/ogg", ""); err == nil {
		t.Fatal("local API unexpectedly used remote voice")
	}
	if _, err := engine.TranscribeExternalVoice(t.Context(), "", audio, "audio/ogg", ""); err == nil {
		t.Fatal("external API accepted missing consent")
	}
	if initial.Load() != 0 {
		t.Fatal("provider received a request without consent")
	}
	if _, err := engine.TranscribeExternalVoice(t.Context(), consent, audio, "audio/ogg", ""); err == nil ||
		!strings.Contains(err.Error(), "307") || strings.Contains(err.Error(), "PERSONAL-MARKER") {
		t.Fatalf("unexpected provider error: %v", err)
	}
	if initial.Load() != 1 || redirected.Load() != 0 {
		t.Fatalf("provider requests=%d, redirected requests=%d", initial.Load(), redirected.Load())
	}
	local := NewEngine(nil, fakeTranscriber{text: "мойка 900"}, remote)
	if host, _ := local.VoiceDisclosure(); host != "" {
		t.Fatal("remote offered despite local transcriber")
	}
	if text, err := local.TranscribeVoice(t.Context(), audio, "audio/ogg", ""); err != nil || text != "мойка 900" {
		t.Fatalf("local transcription: %q, %v", text, err)
	}
}
