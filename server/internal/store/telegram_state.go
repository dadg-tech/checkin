package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

var ErrTelegramMessageProcessed = errors.New("telegram message already processed")
var ErrTelegramProjectLinked = errors.New("telegram expense linked to a retrofit project")

func (s *IntegrationRepo) TelegramState(ctx context.Context, chatID int64) (domain.TelegramChatState, error) {
	return telegramState(ctx, s.DB, chatID)
}

func telegramState(ctx context.Context, db rowQuerier, chatID int64) (domain.TelegramChatState, error) {
	var st domain.TelegramChatState
	err := db.QueryRowContext(ctx, `
		SELECT chat_id, mode, draft_json, pending_file_path, pending_file_name,
		       pending_content_type, pending_size_bytes, last_expense_id, last_attachment_id,
		       last_intake_batch_id, updated_at, COALESCE(user_id, 0), COALESCE(active_car_id, 0), menu_configured_at
		FROM telegram_chat_state WHERE chat_id = ?`, chatID).Scan(
		&st.ChatID, &st.Mode, &st.DraftJSON, &st.PendingFilePath, &st.PendingFileName,
		&st.PendingContentType, &st.PendingSizeBytes, &st.LastExpenseID, &st.LastAttachmentID,
		&st.LastIntakeBatchID, &st.UpdatedAt, &st.UserID, &st.ActiveCarID, &st.MenuConfiguredAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.TelegramChatState{ChatID: chatID}.WithoutDraft(), nil
	}
	return st, err
}

func (s *IntegrationRepo) SaveTelegramState(ctx context.Context, st domain.TelegramChatState) error {
	return saveTelegramState(ctx, s.DB, st)
}

func saveTelegramState(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, st domain.TelegramChatState) error {
	if st.Mode == "" {
		st.Mode = domain.ChatModeIdle
	}
	if st.DraftJSON == "" {
		st.DraftJSON = "{}"
	}
	st.UpdatedAt = domain.Timestamp()
	_, err := db.ExecContext(ctx, `
		INSERT INTO telegram_chat_state (
			chat_id, mode, draft_json, pending_file_path, pending_file_name,
			pending_content_type, pending_size_bytes, last_expense_id, last_attachment_id,
			last_intake_batch_id, updated_at, user_id, active_car_id, menu_configured_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?)
		ON CONFLICT (chat_id) DO UPDATE SET
			mode = excluded.mode,
			draft_json = excluded.draft_json,
			pending_file_path = excluded.pending_file_path,
			pending_file_name = excluded.pending_file_name,
			pending_content_type = excluded.pending_content_type,
			pending_size_bytes = excluded.pending_size_bytes,
			last_expense_id = excluded.last_expense_id,
			last_attachment_id = excluded.last_attachment_id,
			last_intake_batch_id = CASE
				WHEN telegram_chat_state.active_car_id IS NOT NULL
				 AND telegram_chat_state.active_car_id IS DISTINCT FROM excluded.active_car_id
				THEN NULL
				ELSE excluded.last_intake_batch_id
			END,
			updated_at = excluded.updated_at,
			user_id = excluded.user_id,
			active_car_id = excluded.active_car_id`,
		st.ChatID, st.Mode, st.DraftJSON, st.PendingFilePath, st.PendingFileName,
		st.PendingContentType, st.PendingSizeBytes, st.LastExpenseID, st.LastAttachmentID,
		st.LastIntakeBatchID, st.UpdatedAt, st.UserID, st.ActiveCarID, st.MenuConfiguredAt,
	)
	return err
}

// TelegramMenuVersion versions menu_configured_at so existing chats refresh
// their Telegram slash-command menu once when core commands change.
const TelegramMenuVersion = "v3:"

func (s *IntegrationRepo) MarkTelegramMenuConfigured(ctx context.Context, chatID int64, userID domain.UserID, showPicker bool) error {
	_, err := s.DB.ExecContext(ctx, `
		UPDATE telegram_chat_state SET menu_configured_at = ?1
		WHERE chat_id = ?2 AND (
			(SELECT COUNT(*) FROM cars WHERE user_id = ?3 AND archived_at IS NULL) +
			(SELECT COUNT(*) FROM car_members m JOIN cars c ON c.id = m.car_id
			 WHERE m.member_user_id = ?3 AND m.revoked_at IS NULL AND c.archived_at IS NULL) <> 1
		) = ?4`, TelegramMenuVersion+domain.Timestamp(), chatID, userID, showPicker)
	return err
}

func (s *IntegrationRepo) TelegramMessageProcessed(ctx context.Context, chatID int64, messageID int) (bool, error) {
	var processed bool
	err := s.DB.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM telegram_processed_messages WHERE chat_id = ? AND message_id = ?
		)`, chatID, messageID).Scan(&processed)
	return processed, err
}

func (s *IntegrationRepo) SkipTelegramMessage(ctx context.Context, chatID int64, messageID int) error {
	_, err := s.ClaimTelegramMessage(ctx, chatID, messageID)
	return err
}

func (s *IntegrationRepo) ClaimTelegramMessage(ctx context.Context, chatID int64, messageID int) (bool, error) {
	if messageID <= 0 {
		return false, nil
	}
	result, err := s.DB.ExecContext(ctx, `
		INSERT INTO telegram_processed_messages (chat_id, message_id) VALUES (?, ?)
		ON CONFLICT DO NOTHING`, chatID, messageID)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count == 1, err
}

func (s *TelegramRepo) SaveTelegramDraft(ctx context.Context, state domain.TelegramChatState, messageID int) error {
	if state.ActiveCarID != s.scope.CarID || state.UserID != s.scope.UserID {
		return ErrNotFound
	}
	return telegramFuelWrite(ctx, s.carCore, state.ChatID, messageID, func(tx *sql.Tx) error {
		return saveTelegramState(ctx, tx, state)
	})
}

func (s *TelegramRepo) SaveTelegramExpense(ctx context.Context, state domain.TelegramChatState, messageID int, expense domain.Expense, key string, templateID *int64, receipt *domain.Attachment) (domain.Expense, error) {
	saved, _, err := s.SaveTelegramExpenseWithStatus(ctx, state, messageID, expense, key, templateID, receipt, nil)
	return saved, err
}

// SaveTelegramExpenseWithStatus reports template replays separately from a new expense.
// When next is non-nil, the pending draft state is persisted in the same transaction
// as the expense and its undo pointer so an interruption cannot drop a queued draft.
func (s *TelegramRepo) SaveTelegramExpenseWithStatus(ctx context.Context, state domain.TelegramChatState, messageID int, expense domain.Expense, key string, templateID *int64, receipt *domain.Attachment, next *domain.TelegramChatState) (domain.Expense, bool, error) {
	var saved domain.Expense
	var inserted bool
	if state.UserID != s.scope.UserID || (receipt != nil && state.ActiveCarID != s.scope.CarID) {
		return saved, false, ErrNotFound
	}
	err := telegramFuelWrite(ctx, s.carCore, state.ChatID, messageID, func(tx *sql.Tx) error {
		created, fresh, err := s.createExpenseWithTemplate(ctx, tx, expense, key, templateID)
		if err != nil {
			return err
		}
		saved, inserted = created, fresh
		if receipt != nil {
			file := *receipt
			file.ExpenseID = &created.ID
			var attached bool
			if err := tx.QueryRowContext(ctx, `
				SELECT EXISTS (SELECT 1 FROM attachments WHERE car_id = ? AND expense_id = ? AND file_path = ? AND deleted_at IS NULL)
			`, s.scope.CarID, created.ID, file.FilePath).Scan(&attached); err != nil {
				return err
			}
			if !attached {
				if _, err := s.createAttachment(ctx, tx, file); err != nil {
					return err
				}
				saved.AttachmentCount++
			}
		}
		if state.ActiveCarID != s.scope.CarID {
			return nil // A car name in the message routes this expense only.
		}
		savedState := state.WithoutDraft()
		if next != nil {
			savedState = *next
		}
		savedState.LastExpenseID = &created.ID
		savedState.LastAttachmentID = nil
		savedState.LastIntakeBatchID = nil
		return saveTelegramState(ctx, tx, savedState)
	})
	return saved, inserted && err == nil, err
}

func (s *TelegramRepo) SaveTelegramReading(ctx context.Context, chatID int64, messageID int, km int64, date string) (domain.Reading, domain.Car, error) {
	if err := domain.ValidateReading(km, date); err != nil {
		return domain.Reading{}, domain.Car{}, err
	}
	var reading domain.Reading
	var car domain.Car
	err := s.telegramCarWrite(ctx, chatID, messageID, func(tx *sql.Tx) error {
		var err error
		reading, car, err = createReading(ctx, tx, s.scope.CarID, km, date)
		return err
	})
	return reading, car, err
}

func (s *TelegramRepo) AttachTelegramFile(ctx context.Context, state domain.TelegramChatState, attachment domain.Attachment) (domain.Attachment, error) {
	var saved domain.Attachment
	if state.ActiveCarID != s.scope.CarID || state.UserID != s.scope.UserID {
		return saved, ErrNotFound
	}
	err := s.telegramCarWrite(ctx, state.ChatID, 0, func(tx *sql.Tx) error {
		var err error
		if err := s.requireAttachmentTarget(ctx, tx, attachment); err != nil {
			return err
		}
		saved, err = s.createAttachment(ctx, tx, attachment)
		if err != nil {
			return err
		}
		idle := state.WithoutDraft()
		idle.LastAttachmentID = &saved.ID
		idle.LastIntakeBatchID = nil
		return saveTelegramState(ctx, tx, idle)
	})
	return saved, err
}

func (s *TelegramRepo) DeleteTelegramExpense(ctx context.Context, chatID, id int64) ([]string, error) {
	var paths []string
	err := telegramFuelWrite(ctx, s.carCore, chatID, 0, func(tx *sql.Tx) error {
		if err := s.requireAuthor(ctx, tx, "expenses", id); err != nil {
			return err
		}
		var confirmed, linked bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM work_orders WHERE car_id = ?1 AND expense_id = ?2
			UNION ALL SELECT 1 FROM service_payment_links WHERE car_id = ?1 AND expense_id = ?2
		), EXISTS (SELECT 1 FROM retrofit_project_expenses WHERE car_id = ?1 AND expense_id = ?2)`,
			s.scope.CarID, id).Scan(&confirmed, &linked); err != nil {
			return err
		}
		if confirmed {
			return ErrWorkOrderConflict
		}
		if linked {
			return ErrTelegramProjectLinked
		}
		var err error
		paths, err = s.deleteExpenseTx(ctx, tx, id)
		return err
	})
	return paths, err
}

func (s *TelegramRepo) DeleteTelegramAttachment(ctx context.Context, chatID, id int64) (string, error) {
	var path string
	err := s.telegramCarWrite(ctx, chatID, 0, func(tx *sql.Tx) error {
		var err error
		path, err = s.deleteAttachment(ctx, tx, id)
		return err
	})
	return path, err
}

func (s *carCore) telegramCarWrite(ctx context.Context, chatID int64, messageID int, write func(*sql.Tx) error) error {
	return telegramWrite(ctx, s, chatID, messageID, s.requireActiveCarTx, write)
}

// telegramFuelWrite also admits fuel-only members. The write must reject other categories.
func telegramFuelWrite(ctx context.Context, s *carCore, chatID int64, messageID int, write func(*sql.Tx) error) error {
	return telegramWrite(ctx, s, chatID, messageID, func(ctx context.Context, tx *sql.Tx) error {
		return requireActiveFuelCarTx(ctx, s, tx)
	}, write)
}

func telegramWrite(ctx context.Context, s *carCore, chatID int64, messageID int, authorize func(context.Context, *sql.Tx) error, write func(*sql.Tx) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if messageID > 0 {
		var recorded int
		err := tx.QueryRowContext(ctx, `
			INSERT INTO telegram_processed_messages (chat_id, message_id) VALUES (?, ?)
			ON CONFLICT DO NOTHING RETURNING message_id`, chatID, messageID).Scan(&recorded)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrTelegramMessageProcessed
		}
		if err != nil {
			return err
		}
	}
	if err := authorize(ctx, tx); err != nil {
		return err
	}
	sender := s.scope.UserID
	if s.scope.IsMember() {
		sender = s.scope.ActorID
	}
	var active int
	err = tx.QueryRowContext(ctx, "SELECT 1 FROM users WHERE id = ? AND telegram_id = ?", sender, chatID).Scan(&active)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if err := write(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *TelegramRepo) RecentExpenses(ctx context.Context, limit int) ([]domain.Expense, error) {
	if limit <= 0 {
		limit = 5
	}
	return scanAllExpenses(ctx, s.DB, "SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? ORDER BY e.entry_date DESC, e.id DESC LIMIT ?", s.scope.CarID, limit)
}

func (s *TelegramRepo) RecentServiceLogs(ctx context.Context, limit int) ([]domain.ServiceLog, error) {
	if limit <= 0 {
		limit = 5
	}
	rows, err := s.DB.QueryContext(ctx, "SELECT "+logSelectCols(s.isPG())+" FROM service_logs sl WHERE sl.car_id = ? ORDER BY sl.done_date DESC, sl.id DESC LIMIT ?", s.scope.CarID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.ServiceLog, 0, limit)
	for rows.Next() {
		l, err := scanServiceLogWithCount(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, l)
	}
	return items, rows.Err()
}

func (s *TelegramRepo) ExpenseByID(ctx context.Context, id int64) (domain.Expense, error) {
	return scanExpenseOne(ctx, s.DB, "SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, id)
}

func (s *TelegramRepo) ServiceLogByID(ctx context.Context, id int64) (domain.ServiceLog, error) {
	l, err := scanServiceLogWithCount(s.DB.QueryRowContext(ctx, "SELECT "+logSelectCols(s.isPG())+" FROM service_logs sl WHERE sl.car_id = ? AND sl.id = ?", s.scope.CarID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return l, ErrNotFound
	}
	return l, err
}
