package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"

	"checkin/server/internal/domain"
)

func newRecordUUID() string {
	var uuid [16]byte
	rand.Read(uuid[:])
	uuid[6] = uuid[6]&0x0f | 0x40
	uuid[8] = uuid[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", uuid[:4], uuid[4:6], uuid[6:8], uuid[8:10], uuid[10:])
}

func (s *MaintenanceRepo) SaveWarranty(ctx context.Context, id string, w domain.WarrantyInput, today string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if err = s.saveWarrantyTx(ctx, tx, id, w, today); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *carCore) saveWarrantyTx(ctx context.Context, tx *sql.Tx, id string, w domain.WarrantyInput, today string) error {
	if err := w.Validate(id, today); err != nil {
		return err
	}
	var err error
	carID := s.scope.CarID
	if w.ExpenseID != nil {
		err = checkAttachmentTarget(ctx, tx, carID, "expenses", *w.ExpenseID)
	} else {
		err = checkAttachmentTarget(ctx, tx, carID, "service_logs", *w.ServiceLogID)
	}
	if err != nil {
		return err
	}
	// The client reuses its UUID on retries. Renaming a part must not rearm a reminder.
	err = tx.QueryRowContext(ctx, `
		INSERT INTO warranties (car_id, id, expense_id, service_log_id, title, start_date, months, start_km, distance_km)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(car_id, id) DO UPDATE SET
			title=excluded.title, start_date=excluded.start_date, months=excluded.months,
			start_km=excluded.start_km, distance_km=excluded.distance_km,
			notified_at=CASE WHEN warranties.start_date=excluded.start_date AND warranties.months=excluded.months
				AND warranties.start_km IS NOT DISTINCT FROM excluded.start_km AND warranties.distance_km IS NOT DISTINCT FROM excluded.distance_km THEN warranties.notified_at END
		WHERE warranties.expense_id IS NOT DISTINCT FROM excluded.expense_id AND warranties.service_log_id IS NOT DISTINCT FROM excluded.service_log_id
		RETURNING id`, carID, id, w.ExpenseID, w.ServiceLogID, w.Title, w.StartDate, w.Months, w.StartKm, w.DistanceKm).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return &domain.ValidationError{Field: "id", Message: "Гарантия уже привязана к другой записи."}
	}
	return err
}

func (s *MaintenanceRepo) DeleteWarranty(ctx context.Context, id string) error {
	_, err := s.DB.ExecContext(ctx, "DELETE FROM warranties WHERE car_id = ? AND id = ?", s.scope.CarID, id)
	return err
}

func (s *MaintenanceRepo) Warranties(ctx context.Context, today string) ([]domain.Warranty, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	items, err := queryWarranties(ctx, tx, s.scope.CarID, today)
	if err != nil {
		return nil, err
	}
	return items, tx.Commit()
}

func queryWarranties(ctx context.Context, tx *sql.Tx, carID domain.CarID, today string) ([]domain.Warranty, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, expense_id, service_log_id, title, start_date, months, start_km, distance_km, notified_at,
			CASE WHEN w.expense_id IS NOT NULL THEN
				(SELECT count(*) FROM attachments a WHERE a.car_id = w.car_id AND a.expense_id = w.expense_id AND a.deleted_at IS NULL)
			ELSE
				(SELECT count(*) FROM attachments a WHERE a.car_id = w.car_id AND a.service_log_id = w.service_log_id AND a.deleted_at IS NULL)
			END
		FROM warranties w WHERE car_id = ? ORDER BY start_date DESC, id`, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.Warranty, 0)
	for rows.Next() {
		var w domain.Warranty
		if err := rows.Scan(&w.ID, &w.ExpenseID, &w.ServiceLogID, &w.Title, &w.StartDate, &w.Months, &w.StartKm, &w.DistanceKm, &w.NotifiedAt, &w.AttachmentCount); err != nil {
			return nil, err
		}
		items = append(items, w)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return items, nil
	}
	car, err := queryCar(ctx, tx, carID)
	if err != nil {
		return nil, err
	}
	forecast, err := maintenanceMileageForecast(ctx, tx, carID, car, today)
	if err != nil {
		return nil, err
	}
	for i := range items {
		items[i].Evaluate(car, today, forecast)
	}
	return items, nil
}

// A stale file button must stop working once its record has no warranties.
func (s *MaintenanceRepo) WarrantyAttachment(ctx context.Context, id int64) (domain.Attachment, error) {
	return scanAttachment(s.DB.QueryRowContext(ctx, `SELECT `+attachmentColumns+`
		FROM attachments a WHERE a.car_id = ? AND a.id = ? AND a.deleted_at IS NULL
		AND EXISTS (SELECT 1 FROM warranties w WHERE w.car_id = a.car_id
			AND (w.expense_id = a.expense_id OR w.service_log_id = a.service_log_id))`, s.scope.CarID, id))
}
