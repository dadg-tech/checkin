package httpapi

import (
	"checkin/server/internal/auth"
	"checkin/server/internal/ops"
	"checkin/server/internal/receipts"
	"checkin/server/internal/reminders"
)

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
	receipts       receipts.Recognizer
	opsToken       string
	clientErrLimit requestWindowLimiter
	retentionLimit requestWindowLimiter
}
