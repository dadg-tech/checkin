package main

import (
	"testing"
	"time"

	"checkin/server/internal/reminders"
)

func TestReminderConfigDefaultsAndValues(t *testing.T) {
	cfg, err := reminderConfig(testEnv{}.get)
	if err != nil {
		t.Fatal(err)
	}
	wantHours, err := reminders.ParseHours("00-24")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.interval != time.Hour || cfg.hours != wantHours || cfg.heartbeatURL != "" {
		t.Fatalf("defaults = %+v", cfg)
	}
	env := testEnv{
		"REMINDER_CHECK_INTERVAL": "15m",
		"REMINDER_SEND_HOURS":     "08-22",
		"REMINDER_HEARTBEAT_URL":  "https://example.com/heartbeat",
	}
	cfg, err = reminderConfig(env.get)
	if err != nil {
		t.Fatal(err)
	}
	wantHours, err = reminders.ParseHours("08-22")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.interval != 15*time.Minute || cfg.hours != wantHours || cfg.heartbeatURL != "https://example.com/heartbeat" {
		t.Fatalf("configured = %+v", cfg)
	}
	for _, bad := range []testEnv{
		{"REMINDER_CHECK_INTERVAL": "bad"},
		{"REMINDER_CHECK_INTERVAL": "-1h"},
		{"REMINDER_SEND_HOURS": "25-30"},
		{"REMINDER_HEARTBEAT_URL": "http://example.com/heartbeat"},
	} {
		if _, err := reminderConfig(bad.get); err == nil {
			t.Fatalf("expected error for %v", bad)
		}
	}
}

func TestReminderSendHoursUsesProvidedGetenv(t *testing.T) {
	t.Setenv("REMINDER_SEND_HOURS", "bogus")
	hours, err := reminderSendHours(testEnv{"REMINDER_SEND_HOURS": "09-18"}.get)
	if err != nil {
		t.Fatal(err)
	}
	want, err := reminders.ParseHours("09-18")
	if err != nil {
		t.Fatal(err)
	}
	if hours != want {
		t.Fatalf("hours = %+v, want %+v", hours, want)
	}
	if _, err := reminderSendHours(testEnv{"REMINDER_SEND_HOURS": "bad"}.get); err == nil {
		t.Fatal("invalid hours accepted")
	}
}

func TestPollingConfigUsesProvidedGetenv(t *testing.T) {
	t.Setenv("TELEGRAM_BOT_POLLING", "0")
	enabled, err := pollingConfig("serve", "token", testEnv{"TELEGRAM_BOT_POLLING": "1"}.get)
	if err != nil || !enabled {
		t.Fatalf("enabled = %v, err = %v", enabled, err)
	}
	enabled, err = pollingConfig("serve", "token", testEnv{}.get)
	if err != nil || !enabled {
		t.Fatalf("default enabled = %v, err = %v", enabled, err)
	}
	enabled, err = pollingConfig("bot", "token", testEnv{"TELEGRAM_BOT_POLLING": "0"}.get)
	if err == nil || enabled {
		t.Fatalf("bot disabled: enabled = %v, err = %v", enabled, err)
	}
	if _, err := pollingConfig("bot", "", testEnv{}.get); err == nil {
		t.Fatal("bot without token accepted")
	}
	if _, err := pollingConfig("serve", "token", testEnv{"TELEGRAM_BOT_POLLING": "maybe"}.get); err == nil {
		t.Fatal("invalid boolean accepted")
	}
}
