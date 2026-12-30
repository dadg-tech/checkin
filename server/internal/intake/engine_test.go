package intake

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

type fakeExternalTranscriber struct {
	configured bool
	transcribe func(context.Context, []byte, string) (string, error)
}

func (f fakeExternalTranscriber) Configured() bool { return f.configured }

func (fakeExternalTranscriber) VoiceDisclosure() (string, string) {
	return "provider.example:443", "provider-consent"
}

func (f fakeExternalTranscriber) TranscribeExternal(ctx context.Context, data []byte, contentType string, record func(context.Context, string, string, string, domain.AICallStatus, int64)) (string, error) {
	text, err := f.transcribe(ctx, data, contentType)
	if record != nil {
		record(ctx, "voice_transcribe", "whisper-1", "provider.example", domain.AIStatusOK, 25)
	}
	return text, err
}

func TestExternalVoiceRequiresConsent(t *testing.T) {
	t.Parallel()
	var calls, metrics int
	remote := fakeExternalTranscriber{
		configured: true,
		transcribe: func(_ context.Context, data []byte, contentType string) (string, error) {
			calls++
			if string(data) != "audio" || contentType != "audio/ogg" {
				t.Errorf("unexpected audio: %q, %s", data, contentType)
			}
			return "мойка 900", nil
		},
	}
	engine := NewEngine(nil, nil, remote)
	host, consent := engine.VoiceDisclosure()
	if !engine.CanTranscribe() || host != "provider.example:443" || consent != "provider-consent" {
		t.Fatalf("external voice disclosure = %q, %q", host, consent)
	}

	audio := []byte("audio")
	ctx := t.Context()
	record := func(callCtx context.Context, feature, model, providerHost string, status domain.AICallStatus, latency int64) {
		metrics++
		if callCtx != ctx || feature != "voice_transcribe" || model != "whisper-1" ||
			providerHost != "provider.example" || status != domain.AIStatusOK || latency != 25 {
			t.Errorf("unexpected metric: %s, %s, %s, %v, %d", feature, model, providerHost, status, latency)
		}
	}

	if _, err := engine.TranscribeVoice(ctx, audio, "audio/ogg", ""); !errors.Is(err, ErrNoTranscriber) {
		t.Fatalf("local API error = %v", err)
	}
	for _, key := range []string{"", "wrong"} {
		if _, err := engine.TranscribeExternalVoice(ctx, key, audio, "audio/ogg", "", record); err == nil {
			t.Fatalf("external API accepted consent key %q", key)
		}
	}
	if calls != 0 || metrics != 0 {
		t.Fatalf("without consent: calls = %d, metrics = %d", calls, metrics)
	}

	text, err := engine.TranscribeExternalVoice(ctx, consent, audio, "audio/ogg", "caption", nil, record, record)
	if err != nil || text != "мойка 900\ncaption" || calls != 1 || metrics != 2 {
		t.Fatalf("text = %q, err = %v, calls = %d, metrics = %d", text, err, calls, metrics)
	}
}

func TestExternalVoiceReturnsErrNoTranscriberWhenUnconfigured(t *testing.T) {
	t.Parallel()
	engine := NewEngine(nil, nil, fakeExternalTranscriber{})
	if engine.CanTranscribe() {
		t.Fatal("unconfigured external transcriber reported available")
	}
	_, consent := engine.VoiceDisclosure()
	text, err := engine.TranscribeExternalVoice(t.Context(), consent, []byte("audio"), "audio/ogg", "caption")
	if text != "caption" || !errors.Is(err, ErrNoTranscriber) {
		t.Fatalf("text = %q, err = %v", text, err)
	}
}
