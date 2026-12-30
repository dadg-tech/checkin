package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"checkin/server/internal/maintenancelock"
	"time"

	"checkin/server/internal/outbound"
	"checkin/server/internal/reminders"
)

type processMode struct {
	http, jobs, polling bool
}

var processModes = map[string]processMode{
	"serve":  {http: true, jobs: true, polling: true},
	"api":    {http: true},
	"worker": {jobs: true},
	"bot":    {polling: true},
}

// A volume has one polling owner (including the partner bot) and one
// notice dispatcher. Keep lock files in place even after unlocking.
func lockRole(dataDir, role string) (*os.File, error) {
	lock, err := maintenancelock.Acquire(filepath.Join(dataDir, "."+role+".lock"), syscall.LOCK_EX)
	if err != nil {
		return nil, fmt.Errorf("cannot acquire %s role: %w", role, err)
	}
	return lock, nil
}

type reminderSettings struct {
	interval     time.Duration
	hours        reminders.Hours
	heartbeatURL string
}

func envValue(getenv func(string) string, key, fallback string) string {
	if value := getenv(key); value != "" {
		return value
	}
	return fallback
}

func reminderConfig(getenv func(string) string) (reminderSettings, error) {
	interval, err := time.ParseDuration(envValue(getenv, "REMINDER_CHECK_INTERVAL", "1h"))
	if err != nil || interval < 0 {
		return reminderSettings{}, errors.New("REMINDER_CHECK_INTERVAL must be 0 or a positive duration, for example 1h")
	}
	hours, err := reminderSendHours(getenv)
	if err != nil {
		return reminderSettings{}, err
	}
	heartbeat := strings.TrimSpace(getenv("REMINDER_HEARTBEAT_URL"))
	if heartbeat != "" {
		if _, err := outbound.HTTPSURL(heartbeat); err != nil {
			return reminderSettings{}, errors.New("REMINDER_HEARTBEAT_URL must use HTTPS or local loopback")
		}
	}
	return reminderSettings{interval, hours, heartbeat}, nil
}

func reminderSendHours(getenv func(string) string) (reminders.Hours, error) {
	hours, err := reminders.ParseHours(envValue(getenv, "REMINDER_SEND_HOURS", "00-24"))
	if err != nil {
		return hours, fmt.Errorf("REMINDER_SEND_HOURS: %w", err)
	}
	return hours, nil
}

func pollingConfig(command, token string, getenv func(string) string) (bool, error) {
	enabled, err := strconv.ParseBool(envValue(getenv, "TELEGRAM_BOT_POLLING", "1"))
	if err != nil {
		return false, errors.New("TELEGRAM_BOT_POLLING must be a boolean (1 or 0)")
	}
	if command == "bot" && (!enabled || strings.TrimSpace(token) == "") {
		return false, errors.New("bot requires TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_POLLING=1")
	}
	return enabled && token != "", nil
}
