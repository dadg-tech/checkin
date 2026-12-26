package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"checkin/server/internal/domain"
)

var ErrInspectionTemplateChanged = errors.New("inspection template changed")

func scanInspectionTemplate(row scanner) (domain.InspectionTemplate, error) {
	var t domain.InspectionTemplate
	var raw []byte
	if err := row.Scan(&t.ID, &raw); err != nil {
		return t, err
	}
	err := json.Unmarshal(raw, &t.Checklist)
	return t, err
}

func (s *MaintenanceRepo) InspectionTemplates(ctx context.Context) ([]domain.InspectionTemplate, error) {
	return queryItems(ctx, s.DB, scanInspectionTemplate, `
		SELECT id, checklist FROM inspection_templates WHERE car_id = ? ORDER BY id DESC`, s.scope.CarID)
}

const insertInspectionTemplateSQL = `INSERT INTO inspection_templates(car_id, checklist, idempotency_key) VALUES (?, ?, ?)`

func (s *MaintenanceRepo) CreateInspectionTemplate(ctx context.Context, checklist domain.Checklist, key string) (domain.InspectionTemplate, bool, error) {
	t := domain.InspectionTemplate{Checklist: checklist}
	if err := t.Validate(); err != nil {
		return t, false, err
	}
	raw, err := json.Marshal(t.Checklist)
	if err != nil {
		return t, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return t, false, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, insertInspectionTemplateSQL+
		" ON CONFLICT (car_id, idempotency_key) DO NOTHING RETURNING id", s.scope.CarID, string(raw), key).Scan(&t.ID)
	if errors.Is(err, sql.ErrNoRows) {
		existing, err := scanInspectionTemplate(tx.QueryRowContext(ctx, `
			SELECT id, checklist FROM inspection_templates WHERE car_id = ? AND idempotency_key = ?`, s.scope.CarID, key))
		if err == nil && !existing.Checklist.Equal(t.Checklist) {
			return t, false, ErrIdempotencyConflict
		}
		return existing, false, err
	}
	if err != nil {
		return t, false, err
	}
	return t, true, tx.Commit()
}

func (s *MaintenanceRepo) UpdateInspectionTemplate(ctx context.Context, t domain.InspectionTemplate) (domain.InspectionTemplate, error) {
	if err := t.Validate(); err != nil {
		return t, err
	}
	raw, err := json.Marshal(t.Checklist)
	if err != nil {
		return t, err
	}
	err = s.DB.QueryRowContext(ctx, `
		UPDATE inspection_templates SET checklist = ? WHERE car_id = ? AND id = ? RETURNING id`,
		string(raw), s.scope.CarID, t.ID).Scan(&t.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return t, ErrNotFound
	}
	return t, err
}

func (s *MaintenanceRepo) DeleteInspectionTemplate(ctx context.Context, id int64) error {
	result, err := s.DB.ExecContext(ctx, "DELETE FROM inspection_templates WHERE car_id = ? AND id = ?", s.scope.CarID, id)
	return checkDeleted(result, err)
}

const inspectionColumns = "id, source_template_id, inspection_date, odometer_km, report"

func scanInspection(row scanner) (domain.Inspection, int64, error) {
	var item domain.Inspection
	var templateID int64
	var raw []byte
	if err := row.Scan(&item.ID, &templateID, &item.Date, &item.OdometerKm, &raw); err != nil {
		return item, 0, err
	}
	err := json.Unmarshal(raw, &item.InspectionReport)
	return item, templateID, err
}

func (s *MaintenanceRepo) Inspections(ctx context.Context) ([]domain.Inspection, error) {
	return queryItems(ctx, s.DB, func(row scanner) (domain.Inspection, error) {
		item, _, err := scanInspection(row)
		return item, err
	}, "SELECT "+inspectionColumns+" FROM inspections WHERE car_id = ? ORDER BY id DESC", s.scope.CarID)
}

func (s *MaintenanceRepo) CreateInspection(ctx context.Context, t domain.InspectionTemplate, failed []int, key string) (domain.Inspection, bool, error) {
	var result domain.Inspection
	failed = slices.Clone(failed)
	if err := t.ValidateInspection(failed); err != nil {
		return result, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, false, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return result, false, err
	}
	carID := s.scope.CarID
	// A committed retry must still work after the template or mileage has changed.
	existing, templateID, err := scanInspection(tx.QueryRowContext(ctx,
		"SELECT "+inspectionColumns+" FROM inspections WHERE car_id = ? AND idempotency_key = ?", carID, key))
	if err == nil {
		if templateID != t.ID || !existing.Checklist.Equal(t.Checklist) || !slices.Equal(existing.FailedIndexes, failed) {
			return result, false, ErrIdempotencyConflict
		}
		return existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return result, false, err
	}

	var raw []byte
	err = tx.QueryRowContext(ctx, `
		SELECT t.checklist, NULLIF(c.odometer_km, 0)
		FROM inspection_templates t JOIN cars c ON c.id = t.car_id
		WHERE t.car_id = ? AND t.id = ?`, carID, t.ID).Scan(&raw, &result.OdometerKm)
	if errors.Is(err, sql.ErrNoRows) {
		return result, false, ErrNotFound
	}
	if err != nil {
		return result, false, err
	}
	if err = json.Unmarshal(raw, &result.Checklist); err != nil {
		return result, false, err
	}
	if !result.Checklist.Equal(t.Checklist) {
		return result, false, ErrInspectionTemplateChanged
	}
	result.Date = domain.Today()
	if err := insertInspection(ctx, tx, carID, t.ID, &result, failed, key); err != nil {
		return result, false, err
	}
	return result, true, tx.Commit()
}

func insertInspection(ctx context.Context, tx *sql.Tx, carID domain.CarID, templateID int64, result *domain.Inspection, failed []int, key string) error {
	result.FailedIndexes = failed
	result.CreatedIssueIDs = make([]int64, 0, len(failed))
	for _, index := range failed {
		issue := domain.CarIssue{
			Title: result.Items[index], Description: "Осмотр «" + result.Name + "» · Не ОК",
			Severity: domain.SeverityMedium, ReportedDate: result.Date, ReportedOdometerKm: result.OdometerKm,
		}
		if err := domain.ValidateIssue(issue); err != nil {
			return err
		}
		// Use the original item text so reordering the checklist or editing a task won't duplicate it.
		itemKey := fmt.Sprintf("%d:%s", templateID, strings.ToLower(issue.Title))
		err := insertIssue(ctx, tx, carID, &issue, "", itemKey)
		if errors.Is(err, sql.ErrNoRows) {
			continue // This item already has an open issue.
		}
		if err != nil {
			return err
		}
		result.CreatedIssueIDs = append(result.CreatedIssueIDs, issue.ID)
	}
	report, err := json.Marshal(result.InspectionReport)
	if err != nil {
		return err
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO inspections(car_id, source_template_id, inspection_date, odometer_km, report, idempotency_key)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING id`, carID, templateID, result.Date, result.OdometerKm, string(report), key).Scan(&result.ID)
	return err
}
