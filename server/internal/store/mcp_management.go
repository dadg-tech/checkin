package store

import (
	"context"
	"database/sql"
	"strings"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

func (s *MCPRepo) MCPUpdateTireSet(ctx context.Context, season domain.TireSeason, details domain.TireSetDetails, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if !season.Valid() {
		return 0, false, &domain.ValidationError{Field: "season", Message: "Выберите летний или зимний комплект."}
	}
	if err := details.Validate(); err != nil {
		return 0, false, err
	}
	input := struct {
		Season  domain.TireSeason
		Details domain.TireSetDetails
	}{season, details}
	return s.mcpAction(ctx, key, 0, input, func(tx *sql.Tx) (int64, error) {
		if err := updateTireSet(ctx, tx, s.isPG(), s.scope.CarID, s.scope.UserID, season, details); err != nil {
			return 0, err
		}
		return int64(s.scope.CarID), nil
	})
}

type MCPReminderPatch struct {
	Title *string
	Date  *string
}

func (s *MCPRepo) MCPUpdateReminder(ctx context.Context, id int64, patch MCPReminderPatch, key, today string) (int64, bool, error) {
	if patch.Title == nil && patch.Date == nil {
		return 0, false, &domain.ValidationError{Field: "reminder", Message: "Укажите новое название или дату напоминания."}
	}
	return s.mcpAction(ctx, key, id, patch, func(tx *sql.Tx) (int64, error) {
		reminder, sentAt, err := s.reminderForWrite(ctx, tx, id)
		if err != nil {
			return 0, err
		}
		if sentAt != nil {
			return 0, &domain.ValidationError{Field: "reminderId", Message: "Отправленное напоминание нельзя изменить."}
		}
		if patch.Title != nil {
			reminder.Title = strings.TrimSpace(*patch.Title)
			if err := validateReminderTitle(reminder.Title); err != nil {
				return 0, err
			}
		}
		if patch.Date != nil {
			reminder.RemindOn = strings.TrimSpace(*patch.Date)
			if err := validateReminderDate(reminder.RemindOn, today); err != nil {
				return 0, err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE scheduled_reminders SET title = ?, remind_on = ?
			WHERE car_id = ? AND id = ? AND sent_at IS NULL`, reminder.Title, reminder.RemindOn, s.scope.CarID, id); err != nil {
			return 0, err
		}
		return id, nil
	})
}

func (s *MCPRepo) MCPDeleteReminder(ctx context.Context, id int64, key string) (int64, bool, error) {
	return s.mcpAction(ctx, key, id, struct{}{}, func(tx *sql.Tx) (int64, error) {
		_, sentAt, err := s.reminderForWrite(ctx, tx, id)
		if err != nil {
			return 0, err
		}
		if sentAt != nil {
			return 0, &domain.ValidationError{Field: "reminderId", Message: "Отправленное напоминание нельзя удалить."}
		}
		_, err = tx.ExecContext(ctx, `
			DELETE FROM scheduled_reminders WHERE car_id = ? AND id = ? AND sent_at IS NULL`,
			s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		return id, nil
	})
}

func (s *MCPRepo) MCPAddMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones []domain.ServiceZone, key string) (int64, bool, error) {
	if err := maintenance.ValidateNewMaintenance(item, zones); err != nil {
		return 0, false, err
	}
	input := struct {
		Item  domain.MaintenanceItem
		Zones []domain.ServiceZone
	}{item, zones}
	return s.mcpAction(ctx, key, 0, input, func(tx *sql.Tx) (int64, error) {
		item, err := s.createMaintenanceTx(ctx, tx, item, today, zones)
		if err != nil {
			return 0, err
		}
		return item.ID, nil
	})
}

type MCPMaintenancePatch = domain.MaintenanceChanges

func (s *MCPRepo) MCPUpdateMaintenance(ctx context.Context, id int64, patch MCPMaintenancePatch, key, today string) (int64, bool, error) {
	if patch.Empty() {
		return 0, false, &domain.ValidationError{Field: "maintenance", Message: "Укажите хотя бы одно поле для изменения."}
	}
	return s.mcpAction(ctx, key, id, patch, func(tx *sql.Tx) (int64, error) {
		item, err := s.changeMaintenanceTx(ctx, tx, id, today, func(item *domain.MaintenanceItem, _ int64) {
			patch.LastDoneDate = trimPatchDate(patch.LastDoneDate)
			patch.DueDate = trimPatchDate(patch.DueDate)
			patch.Apply(item)
		})
		return item.ID, err
	})
}

type MCPIssuePatch = domain.IssueChanges

func (s *MCPRepo) MCPUpdateIssue(ctx context.Context, id int64, patch MCPIssuePatch, key string) (int64, bool, error) {
	if patch.Empty() {
		return 0, false, &domain.ValidationError{Field: "issue", Message: "Укажите хотя бы одно поле для изменения."}
	}
	return s.mcpAction(ctx, key, id, patch, func(tx *sql.Tx) (int64, error) {
		issue, err := s.updateIssueTx(ctx, tx, id, func(issue *domain.CarIssue) error {
			patch.ReportedDate = trimPatchDate(patch.ReportedDate)
			patch.Apply(issue)
			if issue.ReportedDate > domain.MaxClientToday() {
				return &domain.ValidationError{Field: "reportedDate", Message: "must not be a future date"}
			}
			return nil
		})
		if err != nil {
			return 0, err
		}
		return issue.ID, nil
	})
}

func (s *MCPRepo) MCPReopenIssue(ctx context.Context, id int64, key string) (int64, bool, error) {
	return s.mcpAction(ctx, key, id, struct{}{}, func(tx *sql.Tx) (int64, error) {
		if err := s.requireAuthor(ctx, tx, "car_issues", id); err != nil {
			return 0, err
		}
		issue, err := issueByID(ctx, tx, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		if issue.Status == domain.IssueOpen {
			return 0, &domain.ValidationError{Field: "issueId", Message: "Неисправность уже открыта."}
		}
		var conflict bool
		if err = tx.QueryRowContext(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM car_issues
				WHERE car_id = ? AND id <> ? AND status = 'open'
				  AND inspection_item_key IS NOT NULL
				  AND inspection_item_key = (SELECT inspection_item_key FROM car_issues WHERE car_id = ? AND id = ?)
			)`, s.scope.CarID, id, s.scope.CarID, id).Scan(&conflict); err != nil {
			return 0, err
		}
		if conflict {
			return 0, &domain.ValidationError{Field: "issueId", Message: "По этому пункту осмотра уже есть открытая неисправность."}
		}
		now := domain.Timestamp()
		_, err = tx.ExecContext(ctx, `
			UPDATE car_issues SET status = ?, resolved_at = NULL, resolved_log_id = NULL, updated_at = ?
			WHERE car_id = ? AND id = ?`, domain.IssueOpen, now, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		return id, nil
	})
}

func trimPatchDate(value *string) *string {
	if value == nil {
		return nil
	}
	return new(strings.TrimSpace(*value))
}
