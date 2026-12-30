package main

import "testing"

func TestConfigureIntakeDisablesExternalVoiceForPrivateURL(t *testing.T) {
	env := map[string]string{
		"OPENAI_BASE_URL":         "https://127.0.0.1/v1",
		"OPENAI_TRANSCRIBE_MODEL": "whisper-1",
	}
	_, engine, err := configureIntake(t.Context(), true, func(key string) string { return env[key] })
	if err != nil {
		t.Fatalf("configureIntake returned error: %v", err)
	}
	if engine == nil {
		t.Fatal("expected intake engine")
	}
	if engine.CanTranscribe() {
		t.Fatal("external voice should be disabled for a private/loopback URL")
	}
	if host, consent := engine.VoiceDisclosure(); host != "" || consent != "" {
		t.Fatalf("voice disclosure = %q, %q; want empty", host, consent)
	}
}
