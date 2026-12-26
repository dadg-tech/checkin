package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

func (s *AIRepo) GetAIDigestInsight(ctx context.Context, carID domain.CarID, kind, periodKey string) (string, error) {
	var summary string
	err := s.DB.QueryRowContext(ctx, `
		SELECT summary_text FROM ai_digest_insights WHERE car_id = ? AND kind = ? AND period_key = ?`,
		carID, kind, periodKey).Scan(&summary)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return summary, err
}

func (s *AIRepo) SaveAIDigestInsight(ctx context.Context, carID domain.CarID, kind, periodKey, summary string) error {
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO ai_digest_insights (car_id, kind, period_key, summary_text, created_at)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT (car_id, kind, period_key) DO NOTHING`,
		carID, kind, periodKey, summary, domain.Timestamp())
	return err
}

func (s *AIRepo) PruneAIDigestInsights(ctx context.Context, olderThanISO string) (int64, error) {
	result, err := s.DB.ExecContext(ctx, `DELETE FROM ai_digest_insights WHERE created_at < ?`, olderThanISO)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}
