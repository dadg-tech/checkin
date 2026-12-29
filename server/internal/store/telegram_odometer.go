package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

// SaveTelegramPhotoReading checks the current odometer inside the transaction
// that claims the message. Manual entry can still correct historical mileage.
func (s *TelegramRepo) SaveTelegramPhotoReading(ctx context.Context, chatID int64, messageID int, km int64, date string, followUp bool) (domain.Reading, domain.Car, error) {
	if err := domain.ValidateReading(km, date); err != nil {
		return domain.Reading{}, domain.Car{}, err
	}
	var reading domain.Reading
	var car domain.Car
	var rejected error
	err := s.telegramCarWrite(ctx, chatID, messageID, func(tx *sql.Tx) error {
		carID := s.scope.CarID
		var previous int64
		var recorded string
		if err := tx.QueryRowContext(ctx, `
			SELECT odometer_km, COALESCE(odometer_updated_at, '') FROM cars WHERE id = ?`, carID).
			Scan(&previous, &recorded); err != nil {
			return err
		}
		if km <= previous || recorded > date {
			// Keep the message claim so a redelivery after changing cars cannot
			// write a previously rejected reading to a different car.
			rejected = &domain.ValidationError{Field: "odometerKm",
				Message: "На фото " + domain.FormatOdometerRU(km) + ". В журнале уже есть " +
					domain.FormatOdometerRU(previous) + " за " + domain.FormatDateRU(recorded) + ". Пробег не изменил."}
			return nil
		}

		if followUp {
			// Only complete the sender's own latest fill, including a quick
			// entry made in the Mini App. Never overwrite an existing value.
			now := domain.Timestamp()
			since := time.Now().UTC().Add(-15 * time.Minute).Format(time.RFC3339Nano)
			var expenseID int64
			err := tx.QueryRowContext(ctx, `
				UPDATE expenses SET odometer_km = ?1, updated_at = ?2
				WHERE car_id = ?3 AND id = (SELECT MAX(id) FROM expenses WHERE car_id = ?3 AND category = 'fuel')
				  AND created_by_user_id = (SELECT id FROM users WHERE telegram_id = ?4)
				  AND odometer_km IS NULL AND entry_date = ?5 AND created_at >= ?6
				  AND NOT EXISTS (SELECT 1 FROM bank_operations WHERE car_id = ?3 AND expense_id = expenses.id AND created_expense = 1)
				  AND NOT EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = ?3 AND created_at >= expenses.created_at)
				RETURNING id`, km, now, carID, chatID, date, since).Scan(&expenseID)
			if err == nil {
				if err := enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventExpenseUpdated, expenseID); err != nil {
					return err
				}
				expense := domain.Expense{ID: expenseID, Date: date, OdometerKm: &km, UpdatedAt: now}
				if err := syncExpenseReading(ctx, tx, carID, expense); err != nil {
					return err
				}
				reading, err = expenseIntakeReading(ctx, tx, carID, expenseID)
				if err != nil {
					return err
				}
				car, err = queryCar(ctx, tx, carID)
				return err
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		var err error
		reading, car, err = createReading(ctx, tx, carID, km, date)
		return err
	})
	if err != nil {
		return domain.Reading{}, domain.Car{}, err
	}
	return reading, car, rejected
}
