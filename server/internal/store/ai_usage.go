package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

func (s *AIRepo) ReserveAIQuota(ctx context.Context, user domain.UserID, car domain.CarID, bucket domain.AIQuotaBucket, month string, limit int, now string) (bool, error) {
	result, err := s.DB.ExecContext(ctx, `
		INSERT INTO ai_usage_monthly (user_id, car_id, bucket, month, used_count, updated_at)
		SELECT ?, ?, ?, ?, 1, ? WHERE ? > 0
		ON CONFLICT (user_id, car_id, bucket, month) DO UPDATE
		SET used_count = ai_usage_monthly.used_count + 1, updated_at = excluded.updated_at
		WHERE ai_usage_monthly.used_count < ?`, user, car, bucket, month, now, limit, limit)
	if err != nil {
		return false, err
	}
	affected, err := result.RowsAffected()
	return affected == 1, err
}

func (s *AIRepo) RefundAIQuota(ctx context.Context, user domain.UserID, car domain.CarID, bucket domain.AIQuotaBucket, month, now string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE ai_usage_monthly
		SET used_count = used_count - 1, updated_at = ?
		WHERE user_id = ? AND car_id = ? AND bucket = ? AND month = ? AND used_count > 0`,
		now, user, car, bucket, month)
	return err
}

func (s *AIRepo) AIQuotaStatus(ctx context.Context, user domain.UserID, car domain.CarID, bucket domain.AIQuotaBucket, month string, limit int) (domain.AIQuotaState, error) {
	state := domain.AIQuotaState{Bucket: bucket, Month: month, Limit: limit}
	err := s.DB.QueryRowContext(ctx, `SELECT used_count FROM ai_usage_monthly
		WHERE user_id = ? AND car_id = ? AND bucket = ? AND month = ?`, user, car, bucket, month).Scan(&state.Used)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	state.Remaining = max(0, limit-state.Used)
	return state, err
}

func (s *AIRepo) RecordAICallMetric(ctx context.Context, metric domain.AICallMetric) (int64, error) {
	var id int64
	err := s.DB.QueryRowContext(ctx, `INSERT INTO ai_call_metrics
		(created_at, feature, model, provider_host, status, latency_ms, prompt_tokens, completion_tokens, confirmation_user_id, confirmation_car_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, metric.CreatedAt, metric.Feature, metric.Model,
		metric.ProviderHost, metric.Status, metric.LatencyMs, metric.PromptTokens, metric.CompletionTokens,
		metric.ConfirmationUserID, metric.ConfirmationCarID).Scan(&id)
	return id, err
}

func (s *AIRepo) ConfirmAICallMetric(ctx context.Context, id int64) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE ai_call_metrics SET confirmed = 1 WHERE id = ? AND status = 'ok' AND feature NOT IN ('estimate_parse', 'estimate_vision')`, id)
	return err
}

func (s *AIRepo) ConfirmEstimateAICallMetric(ctx context.Context, id int64, user domain.UserID, car domain.CarID) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE ai_call_metrics
		SET confirmed = 1, confirmation_user_id = NULL, confirmation_car_id = NULL
		WHERE id = ? AND feature IN ('estimate_parse', 'estimate_vision') AND status = 'ok'
			AND confirmation_user_id = ? AND confirmation_car_id = ?`, id, user, car)
	return err
}

func (s *AIRepo) AIModelMetrics(ctx context.Context, fromISO, toISO string) ([]domain.AIModelMetricRow, error) {
	return aiModelMetrics(ctx, s.DB, fromISO, toISO)
}

func aiModelMetrics(ctx context.Context, db interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, fromISO, toISO string) ([]domain.AIModelMetricRow, error) {
	rows, err := db.QueryContext(ctx, `SELECT feature, model, COUNT(*),
		COUNT(*) FILTER (WHERE status = 'ok'), COUNT(*) FILTER (WHERE status = 'error'), COUNT(*) FILTER (WHERE status = 'fallback'),
		AVG(latency_ms), SUM(prompt_tokens), SUM(completion_tokens), SUM(confirmed)
		FROM ai_call_metrics WHERE created_at >= ? AND created_at < ?
		GROUP BY feature, model ORDER BY feature, COUNT(*) DESC, model`, fromISO, toISO)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var metrics []domain.AIModelMetricRow
	for rows.Next() {
		var row domain.AIModelMetricRow
		if err := rows.Scan(&row.Feature, &row.Model, &row.Calls, &row.OkCalls, &row.ErrorCalls,
			&row.FallbackCalls, &row.AvgLatencyMs, &row.PromptTokens, &row.CompletionTokens, &row.ConfirmedCount); err != nil {
			return nil, err
		}
		metrics = append(metrics, row)
	}
	return metrics, rows.Err()
}
