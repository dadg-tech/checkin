package ops

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"reflect"
	"regexp"
	"strings"
	"time"

	"checkin/server/internal/store"
)

type ErrorEvent struct {
	Source string
	Level  string
	Code   string
	Route  string // Registered HTTP pattern or an operation name defined in code.
}

const (
	ResolvedErrorRetention = 30 * 24 * time.Hour
	OpenErrorRetention     = 90 * 24 * time.Hour
)

type ErrorTracker struct {
	wake    chan struct{}
	store   ErrorStore
	alerter *Alerter
	metrics *Metrics
	clock   func() time.Time
}

func NewErrorTracker(db ErrorStore, alerter *Alerter, metrics *Metrics, clock func() time.Time) *ErrorTracker {
	if clock == nil {
		clock = time.Now
	}
	tracker := &ErrorTracker{
		store:   normalizeErrorStore(db),
		wake:    make(chan struct{}, 1),
		alerter: alerter,
		metrics: metrics,
		clock:   clock,
	}
	// Startup maintenance runs even when alert delivery is disabled.
	tracker.RunMaintenance(context.Background())
	return tracker
}

// normalizeErrorStore turns a typed-nil pointer into an untyped nil so the
// storage-disabled path in Capture and RunMaintenance stays reachable.
func normalizeErrorStore(db ErrorStore) ErrorStore {
	if db == nil {
		return nil
	}
	v := reflect.ValueOf(db)
	switch v.Kind() {
	case reflect.Chan, reflect.Func, reflect.Interface, reflect.Map, reflect.Ptr, reflect.Slice:
		if v.IsNil() {
			return nil
		}
	}
	return db
}

// Capture persists a grouped error issue in SQLite and sends a deduplicated symptom alert on new/regressed issues.
func (t *ErrorTracker) Capture(ctx context.Context, ev ErrorEvent) (store.RecordErrorIssueResult, error) {
	if t == nil {
		return store.RecordErrorIssueResult{}, nil
	}
	source, level, code, route := ev.Source, ev.Level, ev.Code, ev.Route
	if level != "fatal" {
		level = "error"
	}
	title := code
	if route != "" {
		title += " (" + route + ")"
	}
	sum := sha256.Sum256([]byte(strings.Join([]string{source, code, route}, "|")))
	fp := hex.EncodeToString(sum[:16])
	metaBytes, _ := json.Marshal(struct {
		RequestID string `json:"requestId,omitempty"`
	}{RequestID: RequestID(ctx)})

	if t.metrics != nil && (source == "web" || source == "miniapp") {
		t.metrics.RecordClientError(source)
	}

	if t.store == nil {
		return store.RecordErrorIssueResult{}, nil
	}

	now := t.clock().UTC()
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()

	res, err := t.store.RecordErrorIssue(writeCtx, store.RecordErrorIssueInput{
		Fingerprint:   fp,
		Source:        source,
		Level:         level,
		Title:         title,
		SampleMessage: code,
		SampleRoute:   route,
		SampleMeta:    string(metaBytes),
		ObservedAt:    now,
	})
	if err != nil {
		slog.Warn("record grouped error issue failed", "source", source)
		return store.RecordErrorIssueResult{}, err
	}

	slog.Warn("diagnostic_issue", "issueId", res.Issue.ID, "code", code, "source", source, "requestId", RequestID(ctx))

	if t.alerter.Enabled() && (res.IsNew || res.Regressed) {
		select {
		case t.wake <- struct{}{}:
		default:
		}
	}
	return res, nil
}

// RunMaintenance scrubs legacy free-form samples and prunes expired issues.
func (t *ErrorTracker) RunMaintenance(ctx context.Context) {
	if t == nil || t.store == nil {
		return
	}
	maintenanceCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if n, err := t.store.ScrubLegacyErrorIssues(maintenanceCtx); err != nil {
		slog.Warn("scrub legacy error issues failed")
	} else if n > 0 {
		slog.Info("scrubbed legacy error issues", "count", n)
	}
	if n, err := t.store.PruneErrorIssues(maintenanceCtx, t.clock().UTC(), ResolvedErrorRetention, OpenErrorRetention); err != nil {
		slog.Warn("prune error issues failed")
	} else if n > 0 {
		slog.Info("pruned expired error issues", "count", n)
	}
}

// RunDelivery runs only in the HTTP process. Restarting it replays unacknowledged issues.
func (t *ErrorTracker) RunDelivery(ctx context.Context) {
	t.RunMaintenance(ctx)
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	maintenanceTicker := time.NewTicker(24 * time.Hour)
	defer maintenanceTicker.Stop()
	for {
		if t.alerter.Enabled() {
			t.deliverPending(ctx)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-t.wake:
		case <-maintenanceTicker.C:
			t.RunMaintenance(ctx)
		}
	}
}

var diagnosticCode = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

func (t *ErrorTracker) deliverPending(ctx context.Context) {
	if t == nil || t.store == nil {
		return
	}
	issues, err := t.store.PendingErrorAlerts(ctx)
	if err != nil {
		slog.Warn("read pending alerts failed")
		return
	}
	for _, i := range issues {
		if ctx.Err() != nil {
			return
		}
		severity := "warning"
		if i.Level == "fatal" || i.Source == "server_panic" || i.Source == "server_worker" {
			severity = "critical"
		}
		code := i.SampleMessage
		sum := sha256.Sum256([]byte(strings.Join([]string{i.Source, code, i.SampleRoute}, "|")))
		if !diagnosticCode.MatchString(code) || hex.EncodeToString(sum[:16]) != i.Fingerprint {
			code = "diagnostic_issue"
		}
		state := "new"
		if i.Occurrences > 1 {
			state = "repeated"
		}
		if t.alerter.Notify(ctx, AlertMessage{Key: "issue:" + i.Fingerprint, Severity: severity, Code: code, IssueID: i.ID, State: state, Cooldown: 30 * time.Minute}) {
			if err := t.store.MarkErrorIssueAlerted(ctx, i.ID, t.clock().UTC()); err != nil {
				slog.Warn("mark alert failed", "issueId", i.ID)
			}
		}
	}
}
