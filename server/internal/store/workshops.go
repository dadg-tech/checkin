package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

const workshopColumns = "id, name, master_name, phone, address, notes, rating, created_at, updated_at" + authorColumn

func scanWorkshop(row scanner) (domain.WorkshopRecord, error) {
	var w domain.WorkshopRecord
	var author sql.NullString
	err := row.Scan(&w.ID, &w.Name, &w.MasterName, &w.Phone, &w.Address, &w.Notes, &w.Rating, &w.CreatedAt, &w.UpdatedAt, &author)
	w.CreatedBy = decodeAuthor(author)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return w, err
}

func (s *MaintenanceRepo) Workshops(ctx context.Context, today string) ([]domain.WorkshopSummary, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.requireCarTx(ctx, tx, false); err != nil {
		return nil, err
	}
	items, err := queryItems(ctx, tx, scanWorkshop, "SELECT "+workshopColumns+" FROM car_workshops WHERE car_id = ?", s.scope.CarID)
	if err != nil {
		return nil, err
	}
	summaries, err := summarizeCarWorkshops(ctx, tx, s.isPG(), s.scope.CarID, items, today)
	if err != nil {
		return nil, err
	}
	return summaries, tx.Commit()
}

func summarizeCarWorkshops(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, items []domain.WorkshopRecord, today string) ([]domain.WorkshopSummary, error) {
	if len(items) == 0 {
		return []domain.WorkshopSummary{}, nil
	}
	rows, err := queryItems(ctx, tx, scanWorkshopLog, `
		WITH payments AS (`+mapPaymentsSQL(pg)+`), all_payments AS (`+allServicePaymentsSQL(pg)+`)
		SELECT sl.id, sl.kind, sl.title, sl.done_date, sl.odometer_km, sl.amount_kopecks, sl.comment, sl.issue_id,
		       COALESCE(sl.expense_id, (SELECT expense_id FROM payments WHERE log_id = sl.id ORDER BY expense_id LIMIT 1)),
		       sl.service_zones, (SELECT `+sqlJSONAgg(pg, "DISTINCT expense_id")+` FROM all_payments WHERE log_id = sl.id)
		FROM service_logs sl WHERE sl.car_id = ?1`, carID)
	if err != nil {
		return nil, err
	}
	logs := make([]domain.RecurrenceLog, 0, len(rows))
	paymentsByLog := make(map[int64][]int64, len(rows))
	for _, row := range rows {
		logs = append(logs, row.log)
		paymentsByLog[row.log.ID] = row.paymentIDs
	}
	expenses, err := queryExpenses(ctx, tx, pg, carID, "", 0)
	if err != nil {
		return nil, err
	}
	issues, err := queryItems(ctx, tx, scanIssue, "SELECT "+issueColumns+" FROM car_issues WHERE car_id = ?", carID)
	if err != nil {
		return nil, err
	}
	warranties, err := queryWarranties(ctx, tx, carID, today)
	if err != nil {
		return nil, err
	}
	var odometer *int64
	if err := tx.QueryRowContext(ctx, "SELECT NULLIF(odometer_km, 0) FROM cars WHERE id = ?", carID).Scan(&odometer); err != nil {
		return nil, err
	}
	return domain.SummarizeWorkshops(items, logs, expenses, paymentsByLog, issues, warranties, today, odometer), nil
}

type workshopLog struct {
	log        domain.RecurrenceLog
	paymentIDs []int64
}

func scanWorkshopLog(row scanner) (workshopLog, error) {
	var entry workshopLog
	var zones, payments []byte
	log := &entry.log
	err := row.Scan(&log.ID, &log.Kind, &log.Title, &log.DoneDate, &log.OdometerKm, &log.Amount, &log.Comment, &log.IssueID, &log.ExpenseID, &zones, &payments)
	if err != nil {
		return entry, err
	}
	if err := json.Unmarshal(zones, &log.Zones); err != nil {
		return entry, err
	}
	err = json.Unmarshal(payments, &entry.paymentIDs)
	return entry, err
}

func (s *MaintenanceRepo) CreateWorkshop(ctx context.Context, input domain.WorkshopInput) (domain.WorkshopSummary, error) {
	input.Name = strings.TrimSpace(input.Name)
	if err := input.Validate(); err != nil {
		return domain.WorkshopSummary{}, err
	}
	var summary domain.WorkshopSummary
	err := withCarWriteTx(ctx, s.carCore, func(tx *sql.Tx) error {
		author := s.scope.ActorID
		if author == 0 {
			author = s.scope.UserID
		}
		now := domain.Timestamp()
		record, err := scanWorkshop(tx.QueryRowContext(ctx, `
		INSERT INTO car_workshops (car_id, name, master_name, phone, address, notes, rating, created_by_user_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING `+workshopColumns,
			s.scope.CarID, input.Name, input.MasterName, input.Phone, input.Address, input.Notes, input.Rating, author, now, now))
		if err != nil {
			return err
		}
		summary, err = summarizeWorkshopWrite(ctx, tx, s.isPG(), s.scope.CarID, record)
		return err
	})
	return summary, err
}

func (s *MaintenanceRepo) UpdateWorkshop(ctx context.Context, id int64, input domain.WorkshopInput) (domain.WorkshopSummary, error) {
	return s.PatchWorkshop(ctx, id, func(w *domain.WorkshopInput) { *w = input })
}

func (s *MaintenanceRepo) PatchWorkshop(ctx context.Context, id int64, apply func(*domain.WorkshopInput)) (domain.WorkshopSummary, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.WorkshopSummary{}, err
	}
	defer tx.Rollback()
	if err := s.requireAuthor(ctx, tx, "car_workshops", id); err != nil {
		return domain.WorkshopSummary{}, err
	}
	record, err := scanWorkshop(tx.QueryRowContext(ctx, "SELECT "+workshopColumns+" FROM car_workshops WHERE car_id = ? AND id = ?", s.scope.CarID, id))
	if err != nil {
		return domain.WorkshopSummary{}, err
	}
	input := record.WorkshopInput
	apply(&input)
	input.Name = strings.TrimSpace(input.Name)
	if err := input.Validate(); err != nil {
		return domain.WorkshopSummary{}, err
	}
	record, err = scanWorkshop(tx.QueryRowContext(ctx, `
		UPDATE car_workshops SET name = ?, master_name = ?, phone = ?, address = ?, notes = ?, rating = ?, updated_at = ?
		WHERE car_id = ? AND id = ? RETURNING `+workshopColumns,
		input.Name, input.MasterName, input.Phone, input.Address, input.Notes, input.Rating, domain.Timestamp(), s.scope.CarID, id))
	if err != nil {
		return domain.WorkshopSummary{}, err
	}
	summary, err := summarizeWorkshopWrite(ctx, tx, s.isPG(), s.scope.CarID, record)
	if err != nil {
		return domain.WorkshopSummary{}, err
	}
	return summary, tx.Commit()
}

func summarizeWorkshopWrite(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, record domain.WorkshopRecord) (domain.WorkshopSummary, error) {
	items, err := summarizeCarWorkshops(ctx, tx, pg, carID, []domain.WorkshopRecord{record}, domain.Today())
	if err != nil {
		return domain.WorkshopSummary{}, err
	}
	return items[0], nil
}

func (s *MaintenanceRepo) DeleteWorkshop(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireAuthor(ctx, tx, "car_workshops", id); err != nil {
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM car_workshops WHERE car_id = ? AND id = ?", s.scope.CarID, id); err != nil {
		return err
	}
	return tx.Commit()
}
