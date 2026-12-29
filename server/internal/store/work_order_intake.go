package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

// A later visit or single-job confirmation supersedes the bot's undo action.
func protectTelegramVisit(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, expenseID int64) error {
	if _, err := tx.ExecContext(ctx, `
		UPDATE telegram_intake_batches SET confirmed_visit = 1
		WHERE car_id = ?1 AND (expense_id = ?2 OR ?2 IN (`+sqlJSONInInts(pg, "additional_expense_ids")+`))`,
		carID, expenseID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `
		UPDATE telegram_chat_state SET last_expense_id = NULL, last_attachment_id = NULL, last_intake_batch_id = NULL
		WHERE active_car_id = ?1 AND (last_intake_batch_id IN (
			SELECT id FROM telegram_intake_batches WHERE car_id = ?1 AND confirmed_visit = 1
		) OR (last_expense_id = ?2 AND last_attachment_id IS NULL))`, carID, expenseID)
	return err
}

// An intake can already contain work and new maintenance dates. Only allow the
// current set of jobs on this exact single-payment batch to be supplemented.
func (s *MaintenanceRepo) intakeOrderLogs(ctx context.Context, tx *sql.Tx, input WorkOrderInput) (map[int64]domain.ServiceLog, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT `+logSelectCols(s.isPG())+`
		FROM telegram_intake_batches b
		JOIN `+sqlJSONEachInts(s.isPG(), "b.service_log_ids", "j")+` ON TRUE
		JOIN service_logs sl ON sl.car_id = b.car_id AND sl.id = j.value
		WHERE b.car_id = ? AND b.expense_id = ? AND b.confirmed_visit = 0
			AND sl.kind IN ('service','repair') AND `+sqlJSONArrayLen(s.isPG(), "b.additional_expense_ids")+` = 0`,
		s.scope.CarID, input.ExpenseID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	logs := make(map[int64]domain.ServiceLog)
	for rows.Next() {
		log, err := scanServiceLogWithCount(rows)
		if err != nil {
			return nil, err
		}
		if log.ExpenseID != nil || log.IssueID != nil || logs[log.ID].ID != 0 {
			return nil, ErrWorkOrderConflict
		}
		logs[log.ID] = log
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	seen := make(map[int64]bool)
	for _, line := range input.Works {
		id := *line.ServiceLogID
		log, ok := logs[id]
		if !ok {
			return nil, ErrNotFound
		}
		if seen[id] || log.Title != line.Title {
			return nil, ErrWorkOrderConflict
		}
		seen[id] = true
	}
	if len(seen) != len(logs) {
		return nil, ErrWorkOrderConflict
	}
	return logs, nil
}

func (s *MaintenanceRepo) supplementIntakeLog(ctx context.Context, tx *sql.Tx, expenseID int64, log domain.ServiceLog, line WorkOrderLine) error {
	if err := s.requireAuthor(ctx, tx, "service_logs", log.ID); err != nil {
		return err
	}
	if log.MaintenanceItemID != nil {
		if err := s.requireAuthor(ctx, tx, "maintenance_items", *log.MaintenanceItemID); err != nil {
			return err
		}
	}
	if err := linkServicePayment(ctx, tx, s.scope.CarID, log.ID, expenseID); err != nil {
		return err
	}
	if line.IssueID != nil {
		if _, err := tx.ExecContext(ctx, `
			UPDATE service_logs SET issue_id = ?, updated_at = ? WHERE car_id = ? AND id = ?`,
			line.IssueID, domain.Timestamp(), s.scope.CarID, log.ID); err != nil {
			return err
		}
	}
	if len(line.Supplies) != 0 {
		_, err := s.consumeSupplies(ctx, tx, log, line.Supplies)
		return err
	}
	return nil
}
