package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

type MissedFuelReminder struct {
	ID          int64
	TelegramID  int64
	CarName     string
	Date        string
	LastDate    string
	DistanceKm  int64
	Amount      domain.Kopecks
	lastFuelID  int64
	lastUpdated string
	savedID     *int64
}

func (s *ExpenseRepo) ClaimMissedFuel(ctx context.Context, now time.Time) (*MissedFuelReminder, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	r := &MissedFuelReminder{Date: now.Format(time.DateOnly)}
	// Reserve one notification per owner, even across cars and concurrent workers.
	// Only an explicit delivery failure releases the reservation early.
	err = tx.QueryRowContext(ctx, `
		SELECT c.name, u.telegram_id FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.id = ? AND u.id = ? AND c.archived_at IS NULL
		  AND u.telegram_id IS NOT NULL AND u.notify_missed_fuel = 1
		  AND NOT EXISTS (
		    SELECT 1 FROM missed_fuel_reminders WHERE user_id = u.id AND claimed_at > ?
		  ) AND NOT EXISTS (
		    SELECT 1 FROM missed_fuel_reminders WHERE car_id = c.id AND dismissed_until > ?
		  )`, s.scope.CarID, s.scope.UserID, now.Add(-72*time.Hour).Unix(), now.Unix()).Scan(&r.CarName, &r.TelegramID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if due, err := fuelGap(ctx, tx, s.scope.CarID, r); err != nil || !due {
		return nil, err
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO missed_fuel_reminders
		  (user_id, car_id, claimed_at, entry_date, amount_kopecks, last_fuel_id, last_fuel_updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		s.scope.UserID, s.scope.CarID, now.Unix(), r.Date, r.Amount, r.lastFuelID, r.lastUpdated).Scan(&r.ID)
	if err != nil {
		return nil, err
	}
	return r, tx.Commit()
}

func (s *ExpenseRepo) FinishMissedFuel(ctx context.Context, id int64, messageID *int64) error {
	const claim = " WHERE car_id = ? AND user_id = ? AND id = ? AND telegram_message_id IS NULL"
	if messageID == nil {
		_, err := s.DB.ExecContext(ctx, "DELETE FROM missed_fuel_reminders"+claim, s.scope.CarID, s.scope.UserID, id)
		return err
	}
	_, err := s.DB.ExecContext(ctx, "UPDATE missed_fuel_reminders SET telegram_message_id = ?"+claim,
		*messageID, s.scope.CarID, s.scope.UserID, id)
	return err
}

// Only the owner who received this alert may act on it. A newer fuel entry,
// an edited anchor or a superseding notification makes the suggestion stale.
func (s *ExpenseRepo) missedFuel(ctx context.Context, db rowQuerier, id int64) (MissedFuelReminder, error) {
	var r MissedFuelReminder
	actor, ok := actorID(ctx)
	if !ok || actor != s.scope.UserID || s.scope.Role == string(domain.RoleEditor) {
		return r, ErrNotFound
	}
	err := db.QueryRowContext(ctx, `
		SELECT r.id, r.entry_date, r.amount_kopecks, r.saved_expense_id, c.name, u.telegram_id
		FROM missed_fuel_reminders r
		JOIN cars c ON c.id = r.car_id AND c.user_id = r.user_id
		JOIN users u ON u.id = r.user_id
		WHERE r.car_id = ? AND r.user_id = ? AND r.id = ? AND c.archived_at IS NULL
		  AND r.telegram_message_id IS NOT NULL AND r.dismissed_until IS NULL
		  AND (r.saved_expense_id IS NOT NULL OR (
		    (r.last_fuel_id, r.last_fuel_updated_at) = (
		        SELECT id, updated_at FROM expenses WHERE car_id = c.id AND category = 'fuel'
		        ORDER BY entry_date DESC, id DESC LIMIT 1
		    ) AND NOT EXISTS (
		        SELECT 1 FROM missed_fuel_reminders WHERE car_id = c.id AND id > r.id AND telegram_message_id IS NOT NULL
		    )
		  ))`, s.scope.CarID, actor, id).
		Scan(&r.ID, &r.Date, &r.Amount, &r.savedID, &r.CarName, &r.TelegramID)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrStaleReminder
	}
	return r, err
}

func (s *ExpenseRepo) MissedFuel(ctx context.Context, id int64) (MissedFuelReminder, error) {
	r, err := s.missedFuel(ctx, s.DB, id)
	if err == nil && r.savedID != nil {
		return r, ErrStaleReminder
	}
	return r, err
}

func (s *ExpenseRepo) DismissMissedFuel(ctx context.Context, id int64, now time.Time) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := s.missedFuel(ctx, tx, id)
	if err != nil {
		return err
	}
	if r.savedID != nil {
		return ErrStaleReminder
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE missed_fuel_reminders SET dismissed_until = ? WHERE car_id = ? AND id = ?`,
		now.AddDate(0, 0, 7).Unix(), s.scope.CarID, id)
	if err != nil {
		return err
	}
	if err := s.finishFuelDraft(ctx, tx, r, nil); err != nil {
		return err
	}
	return tx.Commit()
}

// A one-tap save must leave drafts and undo history for other cars intact.
func (s *ExpenseRepo) finishFuelDraft(ctx context.Context, tx *sql.Tx, r MissedFuelReminder, expenseID *int64) error {
	state, err := telegramState(ctx, tx, r.TelegramID)
	if err != nil {
		return err
	}
	draft, pending := state.MissedFuelDraft()
	if pending && draft.CarID == s.scope.CarID && draft.ReminderID == r.ID {
		state = state.WithoutDraft()
	} else if expenseID == nil || state.ActiveCarID != s.scope.CarID {
		return nil
	}
	if expenseID != nil && state.ActiveCarID == s.scope.CarID {
		state.LastExpenseID, state.LastAttachmentID, state.LastIntakeBatchID = expenseID, nil, nil
	}
	return saveTelegramState(ctx, tx, state)
}

func (s *ExpenseRepo) SaveMissedFuel(ctx context.Context, id int64, amount *domain.Kopecks, chatID int64, messageID int) (domain.Expense, bool, error) {
	var expense domain.Expense
	var created bool
	err := s.telegramCarWrite(ctx, chatID, messageID, func(tx *sql.Tx) error {
		if err := s.lockCarForWrite(ctx, tx); err != nil {
			return err
		}
		r, err := s.missedFuel(ctx, tx, id)
		if err != nil {
			return err
		}
		if chatID != r.TelegramID {
			return ErrNotFound
		}
		key := fmt.Sprintf("telegram:missed-fuel:%d:%d", s.scope.CarID, id)
		if r.savedID != nil {
			expense, err = expenseByKey(ctx, tx, s.isPG(), s.scope.CarID, key)
			if err == nil && expense.ID != *r.savedID {
				return ErrStaleReminder
			}
			return err
		}
		expense = domain.Expense{Date: r.Date, Category: domain.Fuel, Amount: r.Amount, Source: domain.Manual}
		if amount != nil {
			expense.Amount = *amount
		}
		if err := domain.ValidateExpense(expense); err != nil {
			return err
		}
		expense, err = s.insertExpense(ctx, tx, expense, key)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrIdempotencyConflict
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE missed_fuel_reminders SET saved_expense_id = ? WHERE car_id = ? AND id = ?",
			expense.ID, s.scope.CarID, id)
		if err != nil {
			return err
		}
		created = true
		return s.finishFuelDraft(ctx, tx, r, &expense.ID)
	})
	return expense, created && err == nil, err
}
