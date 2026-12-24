package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

const templateColumns = "id, name, category, amount_kopecks, liters_ml, comment, use_count, last_used_at, created_at, updated_at, recurrence_kind, recurrence_day, recurrence_month, next_due_date, last_processed_due_date, last_confirmed_date, last_reminded_date, created_by_user_id"

func scanTemplate(row scanner) (domain.ExpenseTemplate, error) {
	var t domain.ExpenseTemplate
	err := row.Scan(
		&t.ID, &t.Name, &t.Category, &t.Amount, &t.LitersML, &t.Comment,
		&t.UseCount, &t.LastUsedAt, &t.CreatedAt, &t.UpdatedAt,
		&t.RecurrenceKind, &t.RecurrenceDay, &t.RecurrenceMonth, &t.NextDueDate, &t.LastProcessedDueDate, &t.LastConfirmedDate, &t.LastRemindedDate, &t.CreatedByUserID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return t, err
}

func (s *MaintenanceRepo) Templates(ctx context.Context) ([]domain.ExpenseTemplate, error) {
	return queryItems(ctx, s.DB, scanTemplate, `
		SELECT `+templateColumns+`
		FROM expense_templates
		WHERE car_id = ?
		ORDER BY use_count DESC, COALESCE(last_used_at, created_at) DESC, id ASC`, s.scope.CarID)
}

func (s *MaintenanceRepo) TemplateByID(ctx context.Context, id int64) (domain.ExpenseTemplate, error) {
	return scanTemplate(s.DB.QueryRowContext(ctx, "SELECT "+templateColumns+" FROM expense_templates WHERE car_id = ? AND id = ?", s.scope.CarID, id))
}

func (s *MaintenanceRepo) TemplateByKey(ctx context.Context, key string) (domain.ExpenseTemplate, error) {
	return templateByKey(ctx, s.DB, s.scope.CarID, key)
}

func templateByKey(ctx context.Context, db rowQuerier, carID domain.CarID, key string) (domain.ExpenseTemplate, error) {
	return scanTemplate(db.QueryRowContext(ctx, "SELECT "+templateColumns+" FROM expense_templates WHERE car_id = ? AND idempotency_key = ?", carID, key))
}

func (s *MaintenanceRepo) CreateTemplateWithKey(ctx context.Context, t domain.ExpenseTemplate, key string) (domain.ExpenseTemplate, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ExpenseTemplate{}, false, err
	}
	defer tx.Rollback()

	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.ExpenseTemplate{}, false, err
	}
	if err := domain.ValidateExpenseTemplate(&t); err != nil {
		return domain.ExpenseTemplate{}, false, err
	}
	t.SetNextDueDate(domain.ExpenseTemplate{}, time.Now())
	author := s.scope.ActorID
	if id, ok := actorID(ctx); ok {
		author = id
	}
	if author > 0 {
		t.CreatedByUserID = &author
	}
	t.UseCount = 0
	t.LastUsedAt = nil
	t.CreatedAt = domain.Timestamp()
	t.UpdatedAt = t.CreatedAt
	err = tx.QueryRowContext(ctx, `
		INSERT INTO expense_templates (car_id, name, category, amount_kopecks, liters_ml, comment, created_at, updated_at, idempotency_key, created_by_user_id, recurrence_kind, recurrence_day, recurrence_month, next_due_date)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, idempotency_key) DO NOTHING
		RETURNING id`,
		s.scope.CarID, t.Name, t.Category, t.Amount, t.LitersML, t.Comment, t.CreatedAt, t.UpdatedAt, key,
		t.CreatedByUserID, t.RecurrenceKind, t.RecurrenceDay, t.RecurrenceMonth, t.NextDueDate,
	).Scan(&t.ID)
	if errors.Is(err, sql.ErrNoRows) {
		existing, err := templateByKey(ctx, tx, s.scope.CarID, key)
		return existing, false, err
	}
	if err != nil {
		return domain.ExpenseTemplate{}, false, err
	}
	return t, true, tx.Commit()
}

func (s *MaintenanceRepo) UpdateTemplate(ctx context.Context, id int64, apply func(*domain.ExpenseTemplate) error) (domain.ExpenseTemplate, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ExpenseTemplate{}, err
	}
	defer tx.Rollback()

	t, err := s.writableTemplate(ctx, tx, id)
	if err != nil {
		return domain.ExpenseTemplate{}, err
	}
	previous := t
	if err = apply(&t); err != nil {
		return domain.ExpenseTemplate{}, err
	}
	if err := domain.ValidateExpenseTemplate(&t); err != nil {
		return domain.ExpenseTemplate{}, err
	}
	t.SetNextDueDate(previous, time.Now())
	t.UpdatedAt = domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		UPDATE expense_templates
		SET name = ?, category = ?, amount_kopecks = ?, liters_ml = ?, comment = ?, updated_at = ?,
 recurrence_kind = ?, recurrence_day = ?, recurrence_month = ?, next_due_date = ?, last_reminded_date = ?
		WHERE car_id = ? AND id = ?`,
		t.Name, t.Category, t.Amount, t.LitersML, t.Comment, t.UpdatedAt,
		t.RecurrenceKind, t.RecurrenceDay, t.RecurrenceMonth, t.NextDueDate, t.LastRemindedDate, s.scope.CarID, id,
	)
	if err != nil {
		return domain.ExpenseTemplate{}, err
	}
	return t, tx.Commit()
}

func (s *carCore) writableTemplate(ctx context.Context, tx *sql.Tx, id int64) (domain.ExpenseTemplate, error) {
	if err := s.requireAuthor(ctx, tx, "expense_templates", id); err != nil {
		return domain.ExpenseTemplate{}, err
	}
	return scanTemplate(tx.QueryRowContext(ctx, "SELECT "+templateColumns+" FROM expense_templates WHERE car_id = ? AND id = ?", s.scope.CarID, id))
}

func (s *MaintenanceRepo) DeleteTemplate(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireAuthor(ctx, tx, "expense_templates", id); err != nil {
		return err
	}
	if err := checkDeleted(tx.ExecContext(ctx, "DELETE FROM expense_templates WHERE car_id = ? AND id = ?", s.scope.CarID, id)); err != nil {
		return err
	}
	return tx.Commit()
}
