package store

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"time"

	"checkin/server/internal/domain"
)

const (
	AnalyticsRetentionDays = 180
	RetentionFirstCapture  = "first_capture_completed"
)

// recordFirstCaptureMilestone records one durable milestone when a user
// records their first expense, manual reading or service log.
func recordFirstCaptureMilestone(ctx context.Context, tx *sql.Tx, userID domain.UserID, carID domain.CarID, kind string, id int64, at string) error {
	if userID <= 0 {
		return nil
	}
	var earlier bool
	if err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM expenses WHERE created_by_user_id = ?1 AND (?2 <> 'expense' OR id <> ?3)
			UNION ALL
			SELECT 1 FROM odometer_readings WHERE created_by_user_id = ?1 AND (?2 <> 'reading' OR id <> ?3)
			UNION ALL
			SELECT 1 FROM service_logs WHERE created_by_user_id = ?1 AND (?2 <> 'service' OR id <> ?3)
		)`, userID, kind, id).Scan(&earlier); err != nil {
		return err
	}
	if earlier {
		return nil
	}
	if parsed, err := time.Parse(time.RFC3339Nano, at); err == nil {
		at = retentionTimestamp(parsed)
	}
	key := fmt.Sprintf("milestone:%s:%d", RetentionFirstCapture, userID)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO retention_events
			(event_key, user_id, car_id, event, surface, occurred_at, target)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(event_key) DO NOTHING`,
		key, userID, carID, RetentionFirstCapture, analyticsSurface(ctx), at, strconv.FormatInt(id, 10))
	return err
}

// PruneAnalyticsRetention deletes rows older than 180 days, preserving first-capture milestones.
func (s *OpsRepo) PruneAnalyticsRetention(ctx context.Context, now time.Time) (int64, error) {
	cutoff := now.UTC().AddDate(0, 0, -AnalyticsRetentionDays).Format("2006-01-02T15:04:05")
	var total int64
	for _, query := range []string{
		`DELETE FROM product_analytics_events WHERE occurred_at < ?`,
		`DELETE FROM retention_events WHERE occurred_at < ? AND event <> '` + RetentionFirstCapture + `'`,
	} {
		result, err := s.DB.ExecContext(ctx, query, cutoff)
		if err != nil {
			return total, err
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return total, err
		}
		total += affected
	}
	return total, nil
}
