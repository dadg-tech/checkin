package httpapi

import (
	"checkin/server/internal/auth"
	"checkin/server/internal/ops"
	"checkin/server/internal/receipts"
	"checkin/server/internal/reminders"
)

// ProcessHealth supplies the background roles when HTTP runs separately.
type ProcessHealth interface {
	Health() (reminders.RuntimeHealth, ops.PollerHealth, []ops.WorkerStatus)
}

// opsAPI owns health, metrics, admin and retention handlers. It depends only
// on the observability services and a narrow store port.
type opsAPI struct {
	store          opsStore
	auth           *auth.Service
	reminders      *reminders.Service
	metrics        *ops.Metrics
	watchdog       *ops.Watchdog
	errorTracker   *ops.ErrorTracker
	poller         *ops.PollerMonitor
	processHealth  ProcessHealth
	receipts       receipts.Recognizer
	opsToken       string
	clientErrLimit requestWindowLimiter
	webVitalLimit  requestWindowLimiter
	retentionLimit requestWindowLimiter
}
