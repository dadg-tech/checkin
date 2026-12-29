package store

import (
	"context"
	"database/sql"
	"time"

	"checkin/server/internal/domain"
)

const (
	recommendationSnoozeDuration = 7 * 24 * time.Hour
	recommendationCooldownDays   = 7
)

type recommendationState struct {
	status       string
	snoozedUntil int64
	notifiedAt   int64
}

// Recommendations returns visible suggestions for the car with state overlay.
func (s *ReminderRepo) Recommendations(ctx context.Context, now time.Time) (domain.RecommendationList, error) {
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.RecommendationList{}, err
	}
	defer tx.Rollback()
	list, _, err := recommendationData(ctx, tx, s.scope.CarID, now)
	return list, err
}

// ActRecommendation records done, snooze or dismiss for one derived key.
func (s *ReminderRepo) ActRecommendation(ctx context.Context, key string, action domain.RecommendationAction, now time.Time) error {
	if !action.Valid() {
		return &domain.ValidationError{Field: "action", Message: "Выберите действие: done, snooze или dismiss."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	_, keys, err := recommendationData(ctx, tx, s.scope.CarID, now)
	if err != nil {
		return err
	}
	if _, ok := keys[key]; !ok {
		return ErrNotFound
	}
	status := "done"
	if action == domain.RecommendationActionSnooze {
		status = "snoozed"
	} else if action == domain.RecommendationActionDismiss {
		status = "dismissed"
	}
	snoozedUntil := int64(0)
	if action == domain.RecommendationActionSnooze {
		snoozedUntil = now.Add(recommendationSnoozeDuration).Unix()
	}
	var actor any
	if id, ok := actorID(ctx); ok {
		actor = id
	} else if s.scope.ActorID > 0 {
		actor = s.scope.ActorID
	}
	at := now.UTC().Format(time.RFC3339)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO car_recommendation_states
			(car_id, recommendation_key, status, snoozed_until, acted_by_user_id, acted_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, recommendation_key) DO UPDATE SET
			status = excluded.status,
			snoozed_until = excluded.snoozed_until,
			acted_by_user_id = excluded.acted_by_user_id,
			acted_at = excluded.acted_at,
			updated_at = excluded.updated_at`,
		s.scope.CarID, key, status, snoozedUntil, actor, at, now.Unix(), now.Unix())
	if err != nil {
		return err
	}
	return tx.Commit()
}

// MarkRecommendationsNotified records accepted Telegram digest items.
func (s *ReminderRepo) MarkRecommendationsNotified(ctx context.Context, keys []string, now time.Time) error {
	if len(keys) == 0 {
		return nil
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, key := range keys {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO car_recommendation_states
				(car_id, recommendation_key, status, snoozed_until, notified_at, created_at, updated_at)
			VALUES (?, ?, 'open', 0, ?, ?, ?)
			ON CONFLICT (car_id, recommendation_key) DO UPDATE SET
				notified_at = excluded.notified_at,
				updated_at = excluded.updated_at
			WHERE car_recommendation_states.status IN ('open', 'snoozed')`,
			s.scope.CarID, key, now.Unix(), now.Unix(), now.Unix()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func recommendationCooldownElapsed(last int64, now time.Time) bool {
	if last == 0 {
		return true
	}
	lastLocal := time.Unix(last, 0).In(domain.MoscowLocation)
	nowLocal := now.In(domain.MoscowLocation)
	lastDay := time.Date(lastLocal.Year(), lastLocal.Month(), lastLocal.Day(), 0, 0, 0, 0, domain.MoscowLocation)
	nowDay := time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, domain.MoscowLocation)
	return int(nowDay.Sub(lastDay)/(24*time.Hour)) >= recommendationCooldownDays
}

// RecommendationNotificationDue reports whether the car digest cooldown elapsed.
// Cooldown is counted in Moscow calendar days so the weekly Sunday job at 10:00
// is not skipped when the previous delivery completed a few minutes after 10:00.
func RecommendationNotificationDue(list domain.RecommendationList, now time.Time) bool {
	return recommendationCooldownElapsed(list.LastNotifiedAt, now)
}

// RecommendationRepeatDue reports whether one key may appear in a digest again.
func RecommendationRepeatDue(rec domain.Recommendation, now time.Time) bool {
	return recommendationCooldownElapsed(rec.NotifiedAt, now)
}

func recommendationData(ctx context.Context, tx *sql.Tx, carID domain.CarID, now time.Time) (domain.RecommendationList, map[string]domain.Recommendation, error) {
	today := now.Format(time.DateOnly)
	car, err := queryCar(ctx, tx, carID)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	pace, err := maintenanceMileageForecast(ctx, tx, carID, car, today)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+maintenanceColumns+" FROM maintenance_items WHERE car_id = ?", carID)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	items := make([]domain.MaintenanceItem, 0)
	for rows.Next() {
		item, err := scanMaintenance(rows)
		if err != nil {
			rows.Close()
			return domain.RecommendationList{}, nil, err
		}
		item = domain.EvaluateMaintenance(item, car.OdometerKm, today)
		item.EstimatedDueDate = pace.Estimate(item)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return domain.RecommendationList{}, nil, err
	}
	rows.Close()
	policies, err := queryInsurancePolicies(ctx, tx, carID)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	warranties, err := queryWarranties(ctx, tx, carID, today)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	tires, err := queryTires(ctx, tx, carID)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	odometerRecords, err := recommendationOdometerRecords(ctx, tx, carID, today)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	built := domain.BuildRecommendations(domain.RecommendationInput{
		Today: today, Car: car, Items: items, Policies: policies, Warranties: warranties,
		Seasonal: domain.BuildSeasonalTirePlan(today, tires), OdometerRecords: odometerRecords,
	})
	states, err := recommendationStates(ctx, tx, carID)
	if err != nil {
		return domain.RecommendationList{}, nil, err
	}
	list := domain.RecommendationList{
		AsOf: today, CarID: carID, CarName: car.Name, Currency: car.Currency,
		Items: make([]domain.Recommendation, 0, len(built)),
	}
	keys := make(map[string]domain.Recommendation, len(built))
	for _, rec := range built {
		keys[rec.Key] = rec
		if st, ok := states[rec.Key]; ok {
			rec.NotifiedAt = st.notifiedAt
			rec.SnoozedUntil = st.snoozedUntil
			switch st.status {
			case "done", "dismissed":
				continue
			case "snoozed":
				if st.snoozedUntil > now.Unix() {
					continue
				}
			}
		}
		list.Items = append(list.Items, rec)
	}
	for _, st := range states {
		if st.notifiedAt > list.LastNotifiedAt {
			list.LastNotifiedAt = st.notifiedAt
		}
	}
	return list, keys, nil
}

func recommendationOdometerRecords(ctx context.Context, tx *sql.Tx, carID domain.CarID, today string) ([]domain.OdometerRecord, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT day FROM (
			SELECT o.recorded_date AS day
			FROM odometer_readings o
			WHERE o.car_id = ? AND o.recorded_date <= ?
			  AND NOT EXISTS (
			    SELECT 1 FROM expenses e
			    WHERE e.car_id = o.car_id AND e.id = o.expense_id
			      AND COALESCE(e.date_precision, 'day') = 'month'
			  )
			UNION
			SELECT entry_date AS day FROM expenses
			WHERE car_id = ? AND category = 'fuel' AND refund_of_expense_id IS NULL
			  AND COALESCE(date_precision, 'day') <> 'month' AND entry_date <= ?
		) days ORDER BY day DESC LIMIT 10`, carID, today, carID, today)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := make([]domain.OdometerRecord, 0, 10)
	for rows.Next() {
		var record domain.OdometerRecord
		if err := rows.Scan(&record.Date); err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, rows.Err()
}

func recommendationStates(ctx context.Context, tx *sql.Tx, carID domain.CarID) (map[string]recommendationState, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT recommendation_key, status, snoozed_until, notified_at
		FROM car_recommendation_states WHERE car_id = ?`, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	states := make(map[string]recommendationState)
	for rows.Next() {
		var key string
		var st recommendationState
		if err := rows.Scan(&key, &st.status, &st.snoozedUntil, &st.notifiedAt); err != nil {
			return nil, err
		}
		states[key] = st
	}
	return states, rows.Err()
}
