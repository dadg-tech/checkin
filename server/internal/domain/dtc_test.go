package domain

import (
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

func TestDTCDictionaryCoversAllSystems(t *testing.T) {
	systems := map[DTCSystem]bool{}
	for code, entry := range dtcEntries {
		if len(code) != 5 || !dtcPattern.MatchString(code) {
			t.Errorf("invalid dictionary code %q", code)
		}
		if entry.ru == "" || entry.en == "" {
			t.Errorf("%s missing localized description", code)
		}
		if entry.severity != SeverityLow && entry.severity != SeverityMedium && entry.severity != SeverityHigh {
			t.Errorf("%s invalid severity %q", code, entry.severity)
		}
		if want := dtcSystemFor(code); entry.system != want {
			t.Errorf("%s system = %q, want %q", code, entry.system, want)
		}
		systems[entry.system] = true
	}
	for _, system := range []DTCSystem{DTCSystemPowertrain, DTCSystemChassis, DTCSystemBody, DTCSystemNetwork} {
		if !systems[system] {
			t.Errorf("dictionary has no %s codes", system)
		}
	}
}

func TestDTCLookupAndFallback(t *testing.T) {
	info, ok := LookupDTC(" p0171 ")
	if !ok || info.Code != "P0171" || info.System != DTCSystemPowertrain || info.Severity != SeverityHigh ||
		info.DescriptionRU == "" || info.DescriptionEN == "" {
		t.Fatalf("P0171 lookup = %+v, %v", info, ok)
	}
	if info.Description("ru-RU") != info.DescriptionRU || info.Description("en") != info.DescriptionEN {
		t.Fatalf("localization mismatch: %+v", info)
	}
	if _, ok := LookupDTC("P9999"); ok {
		t.Fatal("unknown code appeared in dictionary")
	}
	fallback := DTCInfoFor(" b9999 ")
	if fallback.Code != "B9999" || fallback.System != DTCSystemBody || fallback.Severity != SeverityLow ||
		!strings.Contains(fallback.DescriptionRU, "B9999") || !strings.Contains(fallback.DescriptionEN, "B9999") {
		t.Fatalf("fallback = %+v", fallback)
	}
	title := DTCDraftTitle("p0300")
	if !strings.HasPrefix(title, "P0300 — ") || !strings.Contains(title, "пропуски") && !strings.Contains(title, "Пропуски") {
		t.Fatalf("title = %q", title)
	}
}

func TestTelemetrySocSohValidation(t *testing.T) {
	at := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	valid := TelemetryEvent{Source: TelemetryOBD2, ObservedAt: at, SocPct: new(50.0), SohPct: new(100.0)}
	if err := valid.NormalizeAndValidate(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		field string
		edit  func(*TelemetryEvent)
	}{
		{"socPct", func(e *TelemetryEvent) { e.SocPct = new(-1.0) }},
		{"socPct", func(e *TelemetryEvent) { e.SocPct = new(100.1) }},
		{"sohPct", func(e *TelemetryEvent) { e.SohPct = new(math.NaN()) }},
		{"sohPct", func(e *TelemetryEvent) { e.SohPct = new(101.0) }},
	} {
		event := valid
		tc.edit(&event)
		var validation *ValidationError
		if err := event.NormalizeAndValidate(); !errors.As(err, &validation) || validation.Field != tc.field {
			t.Errorf("expected %s validation error, got %v", tc.field, err)
		}
	}
}

func TestTelemetryConnectorInputValidation(t *testing.T) {
	minimal := TelemetryConnectorInput{Provider: TelemetryConnectorStarLine, Label: "  "}
	if err := minimal.NormalizeAndValidate(); err != nil {
		t.Fatal(err)
	}
	if minimal.Label != "starline" || !minimal.EnabledValue() {
		t.Fatalf("normalized minimal = %+v", minimal)
	}
	disabled := false
	withCredentials := TelemetryConnectorInput{
		Provider: TelemetryConnectorPandora, Label: " Машина ", Enabled: &disabled,
		Credentials: map[string]string{" token ": "abc", "device_id": "1"},
	}
	if err := withCredentials.NormalizeAndValidate(); err != nil {
		t.Fatal(err)
	}
	if withCredentials.Label != "Машина" || withCredentials.EnabledValue() || withCredentials.Credentials["token"] != "abc" {
		t.Fatalf("normalized connector = %+v", withCredentials)
	}
	for _, input := range []TelemetryConnectorInput{
		{Provider: "other"},
		{Provider: TelemetryConnectorWiCAN, Credentials: map[string]string{"": "x"}},
		{Provider: TelemetryConnectorWiCAN, Credentials: map[string]string{"a": "x", " a ": "y"}},
		{Provider: TelemetryConnectorWiCAN, Credentials: map[string]string{"a": "x\x00"}},
	} {
		var validation *ValidationError
		if err := input.NormalizeAndValidate(); !errors.As(err, &validation) {
			t.Errorf("expected validation error for %+v, got %v", input, err)
		}
	}
}
