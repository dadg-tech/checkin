package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"testing"
	"time"
)

func insertRawErrorIssue(t *testing.T, db *Store, fingerprint, source, title, message, stack, route, meta string, status ErrorIssueStatus, occurrences int64, firstSeen, lastSeen string, lastAlerted any) int64 {
	t.Helper()
	res, err := db.DB.ExecContext(context.Background(), `
		INSERT INTO error_issues (
			fingerprint, source, level, title, sample_message, sample_stack, sample_route,
			sample_meta_json, status, occurrences, first_seen_at, last_seen_at, last_alerted_at
		) VALUES (?, 'server_http', 'error', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		fingerprint, title, message, stack, route, meta, status, occurrences, firstSeen, lastSeen, lastAlerted)
	if err != nil {
		t.Fatal(err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestScrubLegacyErrorIssues(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 15, 12, 0, 0, 123456789, time.UTC)
	firstSeen := now.Add(-5 * 24 * time.Hour).Format(time.RFC3339Nano)
	lastSeen := now.Add(-time.Hour).Format(time.RFC3339Nano)
	alerted := now.Add(-2 * time.Hour).Format(time.RFC3339Nano)

	legacySafeRoute := "POST /api/v1/cars/{carId}/expenses"
	legacySafeID := insertRawErrorIssue(t, db,
		"legacy-safe-fingerprint", "server_http",
		"panic: user 123 phone +7 999 000-00-00",
		"panic: failed for token=secret123", "goroutine 1 [running]:\nmain.handler()",
		legacySafeRoute, `{"requestId":"req-secret","query":"token=secret123"}`,
		ErrorIssueIgnored, 7, firstSeen, lastSeen, alerted)

	legacyUnsafeID := insertRawErrorIssue(t, db,
		"legacy-unsafe-fingerprint", "web",
		"TypeError at https://example.test/?token=secret",
		"TypeError: cannot read property of undefined", "at app.js:1:2",
		"GET /api/v1/cars/42?token=secret", `{"email":"person@example.test"}`,
		ErrorIssueOpen, 2, firstSeen, lastSeen, nil)

	sum := sha256.Sum256([]byte("server_http|http_5xx|" + legacySafeRoute))
	validFP := hex.EncodeToString(sum[:16])
	valid, err := db.RecordErrorIssue(ctx, RecordErrorIssueInput{
		Fingerprint:   validFP,
		Source:        "server_http",
		Level:         "error",
		Title:         "http_5xx (" + legacySafeRoute + ")",
		SampleMessage: "http_5xx",
		SampleRoute:   legacySafeRoute,
		SampleMeta:    `{"requestId":"req-1"}`,
		ObservedAt:    now.Add(-time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}

	scrubbed, err := db.ScrubLegacyErrorIssues(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if scrubbed != 2 {
		t.Fatalf("expected 2 scrubbed rows, got %d", scrubbed)
	}

	issues, err := db.ListErrorIssues(ctx, "all", 50)
	if err != nil {
		t.Fatal(err)
	}
	byID := make(map[int64]ErrorIssue, len(issues))
	for _, issue := range issues {
		byID[issue.ID] = issue
	}

	safe := byID[legacySafeID]
	if safe.Fingerprint != "legacy-safe-fingerprint" || safe.Status != ErrorIssueIgnored ||
		safe.Occurrences != 7 || safe.FirstSeenAt != firstSeen || safe.LastSeenAt != lastSeen ||
		safe.LastAlertedAt == nil || *safe.LastAlertedAt != alerted {
		t.Fatalf("legacy identity fields changed: %+v", safe)
	}
	if safe.Title != "diagnostic_issue" || safe.SampleMessage != "diagnostic_issue" ||
		safe.SampleStack != "" || safe.SampleMeta != "{}" || safe.SampleRoute != "" {
		t.Fatalf("legacy row not scrubbed completely: %+v", safe)
	}

	unsafe := byID[legacyUnsafeID]
	if unsafe.Fingerprint != "legacy-unsafe-fingerprint" || unsafe.Status != ErrorIssueOpen ||
		unsafe.Occurrences != 2 || unsafe.FirstSeenAt != firstSeen || unsafe.LastSeenAt != lastSeen ||
		unsafe.LastAlertedAt != nil {
		t.Fatalf("legacy identity fields changed: %+v", unsafe)
	}
	if unsafe.Title != "diagnostic_issue" || unsafe.SampleMessage != "diagnostic_issue" ||
		unsafe.SampleStack != "" || unsafe.SampleMeta != "{}" || unsafe.SampleRoute != "" {
		t.Fatalf("legacy unsafe-route row not scrubbed: %+v", unsafe)
	}

	validAfter := byID[valid.Issue.ID]
	if validAfter.Title != valid.Issue.Title || validAfter.SampleMessage != "http_5xx" ||
		validAfter.SampleStack != "" || validAfter.SampleMeta != `{"requestId":"req-1"}` ||
		validAfter.Fingerprint != validFP {
		t.Fatalf("valid row was modified: %+v", validAfter)
	}

	scrubbed, err = db.ScrubLegacyErrorIssues(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if scrubbed != 0 {
		t.Fatalf("expected scrubbed rows to remain stable, got %d", scrubbed)
	}
}

func TestPruneErrorIssues(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 15, 12, 0, 0, 123456789, time.UTC)

	frac := func(at time.Time) string { return at.Format(time.RFC3339Nano) }
	whole := func(at time.Time) string { return at.Truncate(time.Second).Format("2006-01-02T15:04:05Z") }

	cases := []struct {
		name   string
		status ErrorIssueStatus
		seen   string
		keep   bool
	}{
		{"resolved_old_fractional", ErrorIssueResolved, frac(now.Add(-31 * 24 * time.Hour)), false},
		{"ignored_old_whole", ErrorIssueIgnored, whole(now.Add(-31 * 24 * time.Hour)), false},
		{"resolved_recent_fractional", ErrorIssueResolved, frac(now.Add(-29 * 24 * time.Hour)), true},
		{"ignored_recent_whole", ErrorIssueIgnored, whole(now.Add(-29 * 24 * time.Hour)), true},
		{"open_old_fractional", ErrorIssueOpen, frac(now.Add(-91 * 24 * time.Hour)), false},
		{"open_old_whole", ErrorIssueOpen, whole(now.Add(-91 * 24 * time.Hour)), false},
		{"open_recent_fractional", ErrorIssueOpen, frac(now.Add(-89 * 24 * time.Hour)), true},
		{"open_mid_whole", ErrorIssueOpen, whole(now.Add(-31 * 24 * time.Hour)), true},
		{"malformed_text", ErrorIssueResolved, "not-a-timestamp", true},
		{"malformed_numeric", ErrorIssueResolved, "12345", true},
	}
	ids := make(map[string]int64, len(cases))
	for i, tc := range cases {
		seen := tc.seen
		ids[tc.name] = insertRawErrorIssue(t, db,
			fmt.Sprintf("fp-%d", i), "server_http", "http_5xx", "http_5xx", "", "",
			"{}", tc.status, 1, seen, seen, nil)
	}

	deleted, err := db.PruneErrorIssues(ctx, now, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if deleted != 4 {
		t.Fatalf("expected 4 deleted issues, got %d", deleted)
	}

	rows, err := db.DB.QueryContext(ctx, `SELECT id FROM error_issues`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	remaining := make(map[int64]bool)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		remaining[id] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		if remaining[ids[tc.name]] != tc.keep {
			t.Fatalf("%s: keep=%v, remaining=%v", tc.name, tc.keep, remaining[ids[tc.name]])
		}
	}

	deleted, err = db.PruneErrorIssues(ctx, now, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if deleted != 0 {
		t.Fatalf("expected second prune to delete nothing, got %d", deleted)
	}
}
