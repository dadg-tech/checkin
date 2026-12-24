package ops

import (
	"context"
	"time"

	"checkin/server/internal/store"
)

// ErrorStore is the error-issue persistence port used by ErrorTracker.
type ErrorStore interface {
	MarkErrorIssueAlerted(ctx context.Context, id int64, at time.Time) error
	PendingErrorAlerts(ctx context.Context) ([]store.ErrorIssue, error)
	PruneErrorIssues(ctx context.Context, now time.Time, resolvedRetention, openRetention time.Duration) (int64, error)
	RecordErrorIssue(ctx context.Context, input store.RecordErrorIssueInput) (store.RecordErrorIssueResult, error)
	ScrubLegacyErrorIssues(ctx context.Context) (int64, error)
}
