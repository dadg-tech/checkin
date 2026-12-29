package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

var ErrAlreadyResolved = errors.New("issue already resolved")

const issueColumns = `id, title, description, severity, status, reported_date, reported_odometer_km,
	maintenance_item_id, resolved_at, resolved_log_id, created_at, updated_at` + authorColumn

func scanIssue(row scanner) (domain.CarIssue, error) {
	var issue domain.CarIssue
	var author sql.NullString
	err := row.Scan(&issue.ID, &issue.Title, &issue.Description, &issue.Severity, &issue.Status,
		&issue.ReportedDate, &issue.ReportedOdometerKm, &issue.MaintenanceItemID, &issue.ResolvedAt,
		&issue.ResolvedLogID, &issue.CreatedAt, &issue.UpdatedAt, &author)
	issue.CreatedBy = decodeAuthor(author)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return issue, err
}

func (s *MaintenanceRepo) Issues(ctx context.Context, status string) ([]domain.CarIssue, error) {
	if err := domain.ValidateIssueFilter(status); err != nil {
		return nil, err
	}
	query := "SELECT " + issueColumns + " FROM car_issues WHERE car_id = ?"
	args := []any{s.scope.CarID}
	if status != "" && status != "all" {
		query += " AND status = ?"
		args = append(args, status)
	}
	query += " ORDER BY status ASC, reported_date DESC, id DESC"
	rows, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	issues := make([]domain.CarIssue, 0)
	for rows.Next() {
		issue, err := scanIssue(rows)
		if err != nil {
			return nil, err
		}
		issues = append(issues, issue)
	}
	return issues, rows.Err()
}

func issueByID(ctx context.Context, db rowQuerier, carID domain.CarID, id int64) (domain.CarIssue, error) {
	return scanIssue(db.QueryRowContext(ctx, "SELECT "+issueColumns+" FROM car_issues WHERE car_id = ? AND id = ?", carID, id))
}

func (s *carCore) checkMaintenanceLink(ctx context.Context, tx *sql.Tx, id *int64) error {
	if id == nil {
		return nil
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = ? AND id = ?)", s.scope.CarID, *id).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return &domain.ValidationError{Field: "maintenanceItemId", Message: "Выберите существующее дело этой машины."}
	}
	return s.requireAuthor(ctx, tx, "maintenance_items", *id)
}

func issueByKey(ctx context.Context, db rowQuerier, carID domain.CarID, key string) (domain.CarIssue, error) {
	return scanIssue(db.QueryRowContext(ctx, "SELECT "+issueColumns+" FROM car_issues WHERE car_id = ? AND mcp_request_key = ?", carID, key))
}

func (s *MaintenanceRepo) CreateIssue(ctx context.Context, issue domain.CarIssue, zones ...domain.ServiceZone) (domain.CarIssue, error) {
	created, _, err := s.CreateIssueWithKey(ctx, issue, "", zones...)
	return created, err
}

func (s *MaintenanceRepo) CreateIssueWithKey(ctx context.Context, issue domain.CarIssue, key string, zones ...domain.ServiceZone) (domain.CarIssue, bool, error) {
	if err := domain.ValidateIssue(issue); err != nil {
		return issue, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return issue, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return issue, false, err
	}
	if err = s.checkMaintenanceLink(ctx, tx, issue.MaintenanceItemID); err != nil {
		return issue, false, err
	}
	err = insertIssue(ctx, tx, s.scope.CarID, &issue, key, "")
	if key != "" && errors.Is(err, sql.ErrNoRows) {
		existing, err := issueByKey(ctx, tx, s.scope.CarID, key)
		return existing, false, err
	}
	if err != nil {
		return issue, false, err
	}
	if len(zones) > 0 {
		if err = setServiceZones(ctx, tx, s.isPG(), s.scope.CarID, "issue", issue.ID, zones); err != nil {
			return domain.CarIssue{}, false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return domain.CarIssue{}, false, err
	}
	return issue, true, nil
}

func insertIssue(ctx context.Context, tx *sql.Tx, carID domain.CarID, issue *domain.CarIssue, mcpKey, inspectionKey string) error {
	issue.Status = domain.IssueOpen
	issue.CreatedAt = domain.Timestamp()
	issue.UpdatedAt = issue.CreatedAt
	err := tx.QueryRowContext(ctx, `
		INSERT INTO car_issues (car_id, title, description, severity, status, reported_date,
		    reported_odometer_km, maintenance_item_id, mcp_request_key, inspection_item_key, created_by_user_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?)
		ON CONFLICT DO NOTHING RETURNING id`, carID, issue.Title, issue.Description,
		issue.Severity, issue.Status, issue.ReportedDate, issue.ReportedOdometerKm,
		issue.MaintenanceItemID, mcpKey, inspectionKey, actorArg(ctx), issue.CreatedAt, issue.UpdatedAt).Scan(&issue.ID)
	if err == nil {
		issue.CreatedBy = loadActor(ctx, tx)
	}
	return err
}

func (s *MaintenanceRepo) UpdateIssue(ctx context.Context, id int64, apply func(*domain.CarIssue)) (domain.CarIssue, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.CarIssue{}, err
	}
	defer tx.Rollback()
	issue, err := s.updateIssueTx(ctx, tx, id, func(issue *domain.CarIssue) error {
		apply(issue)
		return nil
	})
	if err != nil {
		return issue, err
	}
	return issue, tx.Commit()
}

func (s *carCore) updateIssueTx(ctx context.Context, tx *sql.Tx, id int64, apply func(*domain.CarIssue) error) (domain.CarIssue, error) {
	if err := s.requireAuthor(ctx, tx, "car_issues", id); err != nil {
		return domain.CarIssue{}, err
	}
	issue, err := issueByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return issue, err
	}
	if err := apply(&issue); err != nil {
		return issue, err
	}
	if err = domain.ValidateIssue(issue); err != nil {
		return issue, err
	}
	if err = s.checkMaintenanceLink(ctx, tx, issue.MaintenanceItemID); err != nil {
		return issue, err
	}
	issue.UpdatedAt = domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		UPDATE car_issues SET title = ?, description = ?, severity = ?, reported_date = ?,
		    reported_odometer_km = ?, maintenance_item_id = ?, updated_at = ? WHERE car_id = ? AND id = ?`,
		issue.Title, issue.Description, issue.Severity, issue.ReportedDate, issue.ReportedOdometerKm,
		issue.MaintenanceItemID, issue.UpdatedAt, s.scope.CarID, id)
	return issue, err
}

func (s *MaintenanceRepo) DeleteIssue(ctx context.Context, id int64) error {
	return s.deleteLinkedRecord(ctx, "car_issues", id)
}

type ResolveIssueResult struct {
	ServiceLogResult
	Issue           domain.CarIssue         `json:"issue"`
	MaintenanceItem *domain.MaintenanceItem `json:"maintenanceItem"`
}

func (s *MaintenanceRepo) ResolveIssue(ctx context.Context, id int64, input domain.ResolveIssueInput, key, today string) (ResolveIssueResult, bool, error) {
	var result ResolveIssueResult
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, false, err
	}
	defer tx.Rollback()
	if err = s.lockCarForWrite(ctx, tx); err != nil {
		return result, false, err
	}
	scope := logScope("issues", id)
	replay, replayErr := s.replayServiceLog(ctx, tx, scope, key, input.WorkInput, &result, &result.ServiceLogResult)
	if replay || (replayErr != nil && !errors.Is(replayErr, ErrIdempotencyConflict)) {
		return result, false, replayErr
	}
	issue, err := issueByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return result, false, err
	}
	if issue.Status == domain.IssueResolved {
		return result, false, ErrAlreadyResolved
	}
	if replayErr != nil {
		return result, false, replayErr
	}
	result, err = s.resolveIssueTx(ctx, tx, issue, input, key, today)
	if err != nil {
		return result, false, err
	}
	err = commitServiceLog(ctx, tx, s.scope.CarID, key, result.ServiceLogResult, result)
	return result, err == nil, err
}

func (s *carCore) resolveIssueTx(ctx context.Context, tx *sql.Tx, issue domain.CarIssue, input domain.ResolveIssueInput, key, today string) (ResolveIssueResult, error) {
	var result ResolveIssueResult
	if err := s.requireAuthor(ctx, tx, "car_issues", issue.ID); err != nil {
		return result, err
	}
	if err := domain.ValidateResolveIssue(input); err != nil {
		return result, err
	}

	link := input.MaintenanceItemID
	if link == nil {
		link = issue.MaintenanceItemID
	}
	item, err := s.resolveMaintenance(ctx, tx, issue.Title, link, input)
	if err != nil {
		return result, err
	}
	log := maintenance.NewServiceLog(domain.LogRepair, issue.Title, input.WorkInput)
	log.IssueID = &issue.ID
	if item != nil {
		if link == nil {
			if _, err := tx.ExecContext(ctx, `
				UPDATE maintenance_items SET service_zones = (
					SELECT service_zones FROM car_issues WHERE car_id = ?1 AND id = ?2
				) WHERE car_id = ?1 AND id = ?3`, s.scope.CarID, issue.ID, item.ID); err != nil {
				return result, err
			}
		}
		log.MaintenanceItemID = &item.ID
		issue.MaintenanceItemID = &item.ID
	}

	result.ServiceLogResult, err = maintenance.RecordWork(ctx, workTx{&MaintenanceRepo{s}, tx, key, logScope("issues", issue.ID)}, log, input.WorkInput, domain.Service)
	if err != nil {
		return result, err
	}
	if item != nil {
		currentItem, err := maintenanceByID(ctx, tx, s.scope.CarID, item.ID)
		if err != nil {
			return result, err
		}
		evaluated := domain.EvaluateMaintenance(currentItem, result.Car.OdometerKm, today)
		result.MaintenanceItem = &evaluated
	}
	if err := markIssueResolved(ctx, tx, s.scope.CarID, &issue, result.Log.ID); err != nil {
		return result, err
	}
	result.Issue = issue
	return result, nil
}

func markIssueResolved(ctx context.Context, tx *sql.Tx, carID domain.CarID, issue *domain.CarIssue, logID int64) error {
	now := domain.Timestamp()
	issue.Status, issue.ResolvedAt, issue.ResolvedLogID, issue.UpdatedAt = domain.IssueResolved, &now, &logID, now
	_, err := tx.ExecContext(ctx, `
		UPDATE car_issues SET status = ?, maintenance_item_id = ?, resolved_at = ?, resolved_log_id = ?,
		    updated_at = ? WHERE car_id = ? AND id = ?`, issue.Status, issue.MaintenanceItemID, issue.ResolvedAt,
		issue.ResolvedLogID, issue.UpdatedAt, carID, issue.ID)
	return err
}

func (s *carCore) resolveMaintenance(ctx context.Context, tx *sql.Tx, title string, link *int64, input domain.ResolveIssueInput) (*domain.MaintenanceItem, error) {
	if link == nil && input.IntervalMonths == nil && input.IntervalKm == nil {
		return nil, nil
	}
	carID := s.scope.CarID
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title = title
	if link != nil {
		var err error
		item, err = maintenanceByID(ctx, tx, carID, *link)
		if err != nil {
			return nil, err
		}
	}
	if input.IntervalMonthsSet || input.IntervalMonths != nil {
		item.IntervalMonths = input.IntervalMonths
	}
	if input.IntervalKmSet || input.IntervalKm != nil {
		item.IntervalKm = input.IntervalKm
	}
	var carKm int64
	if err := tx.QueryRowContext(ctx, "SELECT odometer_km FROM cars WHERE id = ?", carID).Scan(&carKm); err != nil {
		return nil, err
	}
	if err := maintenance.Reschedule(&item, domain.CompleteMaintenanceInput{WorkInput: input.WorkInput}, carKm); err != nil {
		return nil, err
	}
	if link == nil {
		return &item, insertMaintenance(ctx, tx, carID, &item)
	}
	return &item, s.writeMaintenance(ctx, tx, &item)
}
