package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"time"
)

type ErrorIssueStatus string

const (
	ErrorIssueOpen     ErrorIssueStatus = "open"
	ErrorIssueResolved ErrorIssueStatus = "resolved"
	ErrorIssueIgnored  ErrorIssueStatus = "ignored"
)

type ErrorIssue struct {
	ID            int64            `json:"id"`
	Fingerprint   string           `json:"fingerprint"`
	Source        string           `json:"source"`
	Level         string           `json:"level"`
	Title         string           `json:"title"`
	SampleMessage string           `json:"sampleMessage"`
	SampleStack   string           `json:"sampleStack,omitempty"`
	SampleRoute   string           `json:"sampleRoute,omitempty"`
	SampleMeta    string           `json:"sampleMeta,omitempty"`
	Status        ErrorIssueStatus `json:"status"`
	Occurrences   int64            `json:"occurrences"`
	FirstSeenAt   string           `json:"firstSeenAt"`
	LastSeenAt    string           `json:"lastSeenAt"`
	LastAlertedAt *string          `json:"lastAlertedAt,omitempty"`
}

type RecordErrorIssueInput struct {
	Fingerprint   string
	Source        string
	Level         string
	Title         string
	SampleMessage string
	SampleStack   string
	SampleRoute   string
	SampleMeta    string
	ObservedAt    time.Time
}

type RecordErrorIssueResult struct {
	Issue      ErrorIssue
	IsNew      bool
	Regressed  bool
	ShouldKeep bool
}

const (
	maxStoredErrorIssues   = 500
	scrubbedDiagnosticCode = "diagnostic_issue"
)

var diagnosticCodePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// RecordErrorIssue groups an error occurrence by fingerprint.
// A previously resolved issue automatically reopens as a regression; ignored issues stay ignored.
func (s *OpsRepo) RecordErrorIssue(ctx context.Context, input RecordErrorIssueInput) (RecordErrorIssueResult, error) {
	now := input.ObservedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	ts := now.Format(time.RFC3339Nano)
	meta := strings.TrimSpace(input.SampleMeta)
	if meta == "" {
		meta = "{}"
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return RecordErrorIssueResult{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var existing ErrorIssue
	var lastAlerted sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT id, fingerprint, source, level, title, sample_message, sample_stack, sample_route,
		       sample_meta_json, status, occurrences, first_seen_at, last_seen_at, last_alerted_at
		FROM error_issues
		WHERE fingerprint = ?`, input.Fingerprint,
	).Scan(
		&existing.ID, &existing.Fingerprint, &existing.Source, &existing.Level,
		&existing.Title, &existing.SampleMessage, &existing.SampleStack, &existing.SampleRoute,
		&existing.SampleMeta, &existing.Status, &existing.Occurrences,
		&existing.FirstSeenAt, &existing.LastSeenAt, &lastAlerted,
	)

	var result RecordErrorIssueResult
	switch {
	case errors.Is(err, sql.ErrNoRows):
		var id int64
		insertErr := tx.QueryRowContext(ctx, `
			INSERT INTO error_issues (
				fingerprint, source, level, title, sample_message, sample_stack, sample_route,
				sample_meta_json, status, occurrences, first_seen_at, last_seen_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?)
			RETURNING id`,
			input.Fingerprint, input.Source, input.Level, input.Title,
			input.SampleMessage, input.SampleStack, input.SampleRoute, meta, ts, ts,
		).Scan(&id)
		if insertErr != nil {
			return RecordErrorIssueResult{}, insertErr
		}
		result = RecordErrorIssueResult{
			Issue: ErrorIssue{
				ID:            id,
				Fingerprint:   input.Fingerprint,
				Source:        input.Source,
				Level:         input.Level,
				Title:         input.Title,
				SampleMessage: input.SampleMessage,
				SampleStack:   input.SampleStack,
				SampleRoute:   input.SampleRoute,
				SampleMeta:    meta,
				Status:        ErrorIssueOpen,
				Occurrences:   1,
				FirstSeenAt:   ts,
				LastSeenAt:    ts,
			},
			IsNew:      true,
			ShouldKeep: true,
		}
	case err != nil:
		return RecordErrorIssueResult{}, err
	default:
		if lastAlerted.Valid {
			v := lastAlerted.String
			existing.LastAlertedAt = &v
		}
		nextStatus := existing.Status
		regressed := false
		if existing.Status == ErrorIssueResolved {
			nextStatus = ErrorIssueOpen
			regressed = true
			existing.LastAlertedAt = nil
		}
		// Queue a spike atomically with its occurrence, even in a worker process.
		n := existing.Occurrences + 1
		if nextStatus == ErrorIssueOpen && existing.LastAlertedAt != nil && (n == 10 || n == 50 || n%100 == 0) {
			if prev, err := time.Parse(time.RFC3339Nano, *existing.LastAlertedAt); err == nil && now.Sub(prev) >= 30*time.Minute {
				existing.LastAlertedAt = nil
			}
		}
		_, updateErr := tx.ExecContext(ctx, `
			UPDATE error_issues
			SET level = ?, title = ?, sample_message = ?, sample_stack = ?, sample_route = ?,
			    sample_meta_json = ?, last_alerted_at = ?, status = ?, occurrences = occurrences + 1, last_seen_at = ?
			WHERE id = ?`,
			input.Level, input.Title, input.SampleMessage, input.SampleStack, input.SampleRoute,
			meta, existing.LastAlertedAt, nextStatus, ts, existing.ID,
		)
		if updateErr != nil {
			return RecordErrorIssueResult{}, updateErr
		}
		existing.Level = input.Level
		existing.Title = input.Title
		existing.SampleMessage = input.SampleMessage
		existing.SampleStack = input.SampleStack
		existing.SampleRoute = input.SampleRoute
		existing.SampleMeta = meta
		existing.Status = nextStatus
		existing.Occurrences++
		existing.LastSeenAt = ts
		result = RecordErrorIssueResult{
			Issue:      existing,
			Regressed:  regressed,
			ShouldKeep: true,
		}
	}

	// Keep the table bounded on a single VPS so noisy errors never bloat SQLite.
	_, _ = tx.ExecContext(ctx, `
		DELETE FROM error_issues
		WHERE id NOT IN (
			SELECT id FROM error_issues
			ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, last_seen_at DESC
			LIMIT ?
		)`, maxStoredErrorIssues)

	if err := tx.Commit(); err != nil {
		return RecordErrorIssueResult{}, err
	}
	return result, nil
}

func errorIssueFingerprint(source, message, route string) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{source, message, route}, "|")))
	return hex.EncodeToString(sum[:16])
}

func legacyErrorIssueNeedsScrub(issue ErrorIssue) bool {
	if issue.SampleStack != "" {
		return true
	}
	canonicalScrubbed := issue.SampleMessage == scrubbedDiagnosticCode &&
		issue.Title == scrubbedDiagnosticCode &&
		issue.SampleRoute == "" &&
		issue.SampleMeta == "{}"
	if canonicalScrubbed && errorIssueFingerprint(issue.Source, issue.SampleMessage, issue.SampleRoute) != issue.Fingerprint {
		// Fingerprints are preserved when scrubbing legacy rows, so do not rewrite them forever.
		return false
	}
	if !diagnosticCodePattern.MatchString(issue.SampleMessage) {
		return true
	}
	expectedTitle := issue.SampleMessage
	if issue.SampleRoute != "" {
		expectedTitle += " (" + issue.SampleRoute + ")"
	}
	if issue.Title != expectedTitle {
		return true
	}
	return errorIssueFingerprint(issue.Source, issue.SampleMessage, issue.SampleRoute) != issue.Fingerprint
}

// ScrubLegacyErrorIssues rewrites historical free-form diagnostics into bounded
// codes without changing issue identity used by alert links and deduplication.
func (s *OpsRepo) ScrubLegacyErrorIssues(ctx context.Context) (int64, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, `
		SELECT id, fingerprint, source, title, sample_message, sample_stack, sample_route, sample_meta_json
		FROM error_issues
		ORDER BY id
		LIMIT ?`, maxStoredErrorIssues)
	if err != nil {
		return 0, err
	}
	var legacy []ErrorIssue
	for rows.Next() {
		var item ErrorIssue
		if err := rows.Scan(
			&item.ID, &item.Fingerprint, &item.Source, &item.Title,
			&item.SampleMessage, &item.SampleStack, &item.SampleRoute, &item.SampleMeta,
		); err != nil {
			rows.Close()
			return 0, err
		}
		if legacyErrorIssueNeedsScrub(item) {
			legacy = append(legacy, item)
		}
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}

	var scrubbed int64
	for _, item := range legacy {
		res, err := tx.ExecContext(ctx, `
			UPDATE error_issues
			SET title = ?, sample_message = ?, sample_stack = '', sample_route = '', sample_meta_json = '{}'
			WHERE id = ?`,
			scrubbedDiagnosticCode, scrubbedDiagnosticCode, item.ID)
		if err != nil {
			return 0, err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return 0, err
		}
		scrubbed += affected
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return scrubbed, nil
}

func parseErrorIssueTime(raw string) (time.Time, bool) {
	if ts, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return ts.UTC(), true
	}
	if ts, err := time.Parse(time.RFC3339, raw); err == nil {
		return ts.UTC(), true
	}
	return time.Time{}, false
}

// PruneErrorIssues deletes diagnostic issues older than the retention window.
// Non-positive durations use the production defaults of 30 and 90 days.
func (s *OpsRepo) PruneErrorIssues(ctx context.Context, now time.Time, resolvedRetention, openRetention time.Duration) (int64, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if resolvedRetention <= 0 {
		resolvedRetention = 30 * 24 * time.Hour
	}
	if openRetention <= 0 {
		openRetention = 90 * 24 * time.Hour
	}
	cutoffResolved := now.UTC().Add(-resolvedRetention)
	cutoffOpen := now.UTC().Add(-openRetention)

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, `SELECT id, status, last_seen_at FROM error_issues`)
	if err != nil {
		return 0, err
	}
	var expiredIDs []int64
	for rows.Next() {
		var id int64
		var status ErrorIssueStatus
		var rawSeen string
		if err := rows.Scan(&id, &status, &rawSeen); err != nil {
			rows.Close()
			return 0, err
		}
		seenAt, ok := parseErrorIssueTime(rawSeen)
		if !ok {
			continue
		}
		switch status {
		case ErrorIssueResolved, ErrorIssueIgnored:
			if seenAt.Before(cutoffResolved) {
				expiredIDs = append(expiredIDs, id)
			}
		case ErrorIssueOpen:
			if seenAt.Before(cutoffOpen) {
				expiredIDs = append(expiredIDs, id)
			}
		}
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}

	var deleted int64
	for _, id := range expiredIDs {
		res, err := tx.ExecContext(ctx, `DELETE FROM error_issues WHERE id = ?`, id)
		if err != nil {
			return 0, err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return 0, err
		}
		deleted += affected
	}

	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return deleted, nil
}

func (s *OpsRepo) MarkErrorIssueAlerted(ctx context.Context, id int64, at time.Time) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE error_issues SET last_alerted_at = ? WHERE id = ?`,
		at.UTC().Format(time.RFC3339Nano), id)
	return err
}

func (s *OpsRepo) ListErrorIssues(ctx context.Context, status string, limit int) ([]ErrorIssue, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var rows *sql.Rows
	var err error
	if status != "" && status != "all" {
		rows, err = s.DB.QueryContext(ctx, `
			SELECT id, fingerprint, source, level, title, sample_message, sample_stack, sample_route,
			       sample_meta_json, status, occurrences, first_seen_at, last_seen_at, last_alerted_at
			FROM error_issues
			WHERE status = ?
			ORDER BY last_seen_at DESC, id DESC
			LIMIT ?`, status, limit)
	} else {
		rows, err = s.DB.QueryContext(ctx, `
			SELECT id, fingerprint, source, level, title, sample_message, sample_stack, sample_route,
			       sample_meta_json, status, occurrences, first_seen_at, last_seen_at, last_alerted_at
			FROM error_issues
			ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'resolved' THEN 1 ELSE 2 END, last_seen_at DESC, id DESC
			LIMIT ?`, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	issues := make([]ErrorIssue, 0)
	for rows.Next() {
		var item ErrorIssue
		var lastAlerted sql.NullString
		if err := rows.Scan(
			&item.ID, &item.Fingerprint, &item.Source, &item.Level,
			&item.Title, &item.SampleMessage, &item.SampleStack, &item.SampleRoute,
			&item.SampleMeta, &item.Status, &item.Occurrences,
			&item.FirstSeenAt, &item.LastSeenAt, &lastAlerted,
		); err != nil {
			return nil, err
		}
		if lastAlerted.Valid {
			v := lastAlerted.String
			item.LastAlertedAt = &v
		}
		issues = append(issues, item)
	}
	return issues, rows.Err()
}

func (s *OpsRepo) UpdateErrorIssueStatus(ctx context.Context, id int64, status ErrorIssueStatus) (ErrorIssue, error) {
	res, err := s.DB.ExecContext(ctx, `UPDATE error_issues SET status = ? WHERE id = ?`, status, id)
	if err != nil {
		return ErrorIssue{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return ErrorIssue{}, err
	}
	if affected == 0 {
		return ErrorIssue{}, ErrNotFound
	}
	var item ErrorIssue
	var lastAlerted sql.NullString
	err = s.DB.QueryRowContext(ctx, `
		SELECT id, fingerprint, source, level, title, sample_message, sample_stack, sample_route,
		       sample_meta_json, status, occurrences, first_seen_at, last_seen_at, last_alerted_at
		FROM error_issues
		WHERE id = ?`, id,
	).Scan(
		&item.ID, &item.Fingerprint, &item.Source, &item.Level,
		&item.Title, &item.SampleMessage, &item.SampleStack, &item.SampleRoute,
		&item.SampleMeta, &item.Status, &item.Occurrences,
		&item.FirstSeenAt, &item.LastSeenAt, &lastAlerted,
	)
	if err != nil {
		return ErrorIssue{}, err
	}
	if lastAlerted.Valid {
		v := lastAlerted.String
		item.LastAlertedAt = &v
	}
	return item, nil
}

func (s *OpsRepo) OpenErrorIssueCount(ctx context.Context) (int64, error) {
	var count int64
	err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM error_issues WHERE status = 'open'`).Scan(&count)
	return count, err
}

// HealthCheck verifies SQLite connectivity, WAL mode, and schema readability.
func (s *OpsRepo) HealthCheck(ctx context.Context) (journalMode string, err error) {
	if s == nil || s.storeCore == nil || s.DB == nil {
		return "", errors.New("database handle is nil")
	}
	var ping int
	if err := s.DB.QueryRowContext(ctx, `SELECT 1`).Scan(&ping); err != nil {
		return "", err
	}
	if s.IsPostgres() {
		return "postgres", nil
	}
	if err := s.DB.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&journalMode); err != nil {
		return "", err
	}
	return journalMode, nil
}

// PendingErrorAlerts uses the bounded issue table as a durable, coalesced retry queue.
// Never export historical free-form messages as diagnostic codes.
func (s *OpsRepo) PendingErrorAlerts(ctx context.Context) ([]ErrorIssue, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id,fingerprint,source,level,sample_message,sample_route,occurrences
 FROM error_issues WHERE status='open' AND last_alerted_at IS NULL ORDER BY id LIMIT 500`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var issues []ErrorIssue
	for rows.Next() {
		var i ErrorIssue
		if err := rows.Scan(&i.ID, &i.Fingerprint, &i.Source, &i.Level, &i.SampleMessage, &i.SampleRoute, &i.Occurrences); err != nil {
			return nil, err
		}
		issues = append(issues, i)
	}
	return issues, rows.Err()
}
