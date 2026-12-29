package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

func (s *AutomationRepo) CreateAutomationFuel(ctx context.Context, e domain.Expense, key string) (domain.Expense, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Expense{}, false, err
	}
	defer tx.Rollback()

	odometer, archived, err := automationCar(ctx, tx, s.scope)
	if err != nil {
		return domain.Expense{}, false, err
	}
	if prior, err := expenseByKey(ctx, tx, s.isPG(), s.scope.CarID, key); err == nil {
		if !domain.SameAutomationFuel(prior, e) {
			return domain.Expense{}, false, ErrIdempotencyConflict
		}
		return prior, false, nil
	} else if !errors.Is(err, ErrNotFound) {
		return domain.Expense{}, false, err
	}
	if archived {
		return domain.Expense{}, false, ErrNotFound
	}
	if e.OdometerKm != nil && *e.OdometerKm < odometer {
		return domain.Expense{}, false, odometerDecrease()
	}
	if e.Date == "" {
		e.Date = domain.Today()
	}
	saved, created, err := s.createExpenseWithTemplate(ctx, tx, e, key, nil)
	if err != nil {
		return domain.Expense{}, false, err
	}
	return saved, created, tx.Commit()
}

func (s *AutomationRepo) CreateAutomationReading(ctx context.Context, km int64, date, key string) (domain.Reading, bool, error) {
	return s.createAutomationReading(ctx, km, date, key, nil)
}

func (s *AutomationRepo) CaptureHomeAssistantMileage(ctx context.Context, km int64, observedAt time.Time, key string) (domain.Reading, bool, error) {
	return s.createAutomationReading(ctx, km, observedAt.Format(time.DateOnly), key, &observedAt)
}

func (s *AutomationRepo) createAutomationReading(ctx context.Context, km int64, date, key string, observedAt *time.Time) (domain.Reading, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Reading{}, false, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return domain.Reading{}, false, err
	}

	odometer, archived, err := automationCar(ctx, tx, s.scope)
	if err != nil {
		return domain.Reading{}, false, err
	}
	prior, err := manualReadingByKey(ctx, tx, s.scope.CarID, key)
	switch {
	case err == nil:
		var storedAt string
		var storedKm int64
		err := tx.QueryRowContext(ctx, `SELECT observed_at, odometer_km FROM car_telemetry_events
			WHERE car_id = ? AND source = ? AND external_id = ?`, s.scope.CarID, domain.TelemetryHomeAssistant, key).Scan(&storedAt, &storedKm)
		switch {
		case err == nil:
			// The original observation survives corrections to the journal entry.
			if observedAt == nil || storedKm != km || storedAt != observedAt.UTC().Format(telemetryTimeLayout) {
				return domain.Reading{}, false, ErrIdempotencyConflict
			}
		case errors.Is(err, sql.ErrNoRows):
			if observedAt != nil || prior.OdometerKm != km || (date != "" && prior.RecordedDate != date) {
				return domain.Reading{}, false, ErrIdempotencyConflict
			}
		default:
			return domain.Reading{}, false, err
		}
		return prior, false, nil
	case !errors.Is(err, sql.ErrNoRows):
		return domain.Reading{}, false, err
	}
	if archived {
		return domain.Reading{}, false, ErrNotFound
	}
	if km < odometer {
		return domain.Reading{}, false, odometerDecrease()
	}
	if date == "" {
		date = domain.Today()
	}
	if observedAt != nil {
		if err := s.captureMileageObservation(ctx, tx, km, odometer, date, *observedAt, key); err != nil {
			return domain.Reading{}, false, err
		}
	}
	reading, created, err := insertManualReading(ctx, tx, s.scope.CarID, km, date, key)
	if err != nil {
		return domain.Reading{}, false, err
	}
	return reading, created, tx.Commit()
}

func odometerDecrease() error {
	return &domain.ValidationError{Field: "odometerKm", Message: "Пробег меньше уже записанного. Проверьте показания."}
}

func automationCar(ctx context.Context, tx *sql.Tx, scope domain.CarScope) (odometer int64, archived bool, err error) {
	var archivedAt *string
	err = tx.QueryRowContext(ctx, `
		SELECT c.odometer_km, c.archived_at FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.id = ? AND c.user_id = ? AND u.telegram_id > 0`, scope.CarID, scope.UserID).
		Scan(&odometer, &archivedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return odometer, archivedAt != nil, err
}
