package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"checkin/server/internal/domain"
)

const incidentCaseColumns = `id, car_id, user_id, incident_date, incident_type, title, location_note,
	insurance_policy_id, claim_number, claim_status, estimated_damage_minor, payout_minor,
	checklist_json, notes, linked_expense_id, linked_service_log_id, created_at, updated_at`

const incidentCaseFileColumns = `id, case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at`

func scanIncidentCase(row scanner) (domain.IncidentCase, error) {
	var c domain.IncidentCase
	var raw []byte
	err := row.Scan(&c.ID, &c.CarID, &c.UserID, &c.IncidentDate, &c.IncidentType, &c.Title, &c.LocationNote,
		&c.InsurancePolicyID, &c.ClaimNumber, &c.ClaimStatus, &c.EstimatedDamageMinor, &c.PayoutMinor,
		&raw, &c.Notes, &c.LinkedExpenseID, &c.LinkedServiceLogID, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return c, ErrNotFound
	}
	if err != nil {
		return domain.IncidentCase{}, err
	}
	if err = json.Unmarshal(raw, &c.Checklist); err != nil {
		return domain.IncidentCase{}, err
	}
	if c.Checklist == nil {
		c.Checklist = []domain.IncidentChecklistItem{}
	}
	return c, nil
}

func scanIncidentCaseFile(row scanner) (domain.IncidentCaseFile, error) {
	var f domain.IncidentCaseFile
	err := row.Scan(&f.ID, &f.CaseID, &f.CarID, &f.FilePath, &f.OriginalName, &f.MimeType, &f.SizeBytes, &f.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return f, err
}

func (s *MaintenanceRepo) IncidentCases(ctx context.Context) ([]domain.IncidentCase, error) {
	if err := s.requireOwner(ctx); err != nil {
		return nil, err
	}
	return queryItems(ctx, s.DB, scanIncidentCase, `
		SELECT `+incidentCaseColumns+` FROM incident_cases
		WHERE car_id = ? AND user_id = ? ORDER BY incident_date DESC, id DESC`, s.scope.CarID, s.scope.UserID)
}

func (s *MaintenanceRepo) IncidentCase(ctx context.Context, id int64) (domain.IncidentCase, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.IncidentCase{}, err
	}
	return scanIncidentCase(s.DB.QueryRowContext(ctx, `
		SELECT `+incidentCaseColumns+` FROM incident_cases
		WHERE id = ? AND car_id = ? AND user_id = ?`, id, s.scope.CarID, s.scope.UserID))
}

func checkIncidentLink(ctx context.Context, tx *sql.Tx, table string, id *int64, carID domain.CarID) error {
	if id == nil {
		return nil
	}
	var exists int
	err := tx.QueryRowContext(ctx, "SELECT 1 FROM "+table+" WHERE id = ? AND car_id = ?", *id, carID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func validateIncidentLinks(ctx context.Context, tx *sql.Tx, input domain.IncidentCaseInput, carID domain.CarID) error {
	for _, link := range []struct {
		table string
		id    *int64
	}{
		{"insurance_policies", input.InsurancePolicyID},
		{"expenses", input.LinkedExpenseID},
		{"service_logs", input.LinkedServiceLogID},
	} {
		if err := checkIncidentLink(ctx, tx, link.table, link.id, carID); err != nil {
			return err
		}
	}
	return nil
}

func marshalIncidentChecklist(items []domain.IncidentChecklistItem) (string, error) {
	raw, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (s *MaintenanceRepo) CreateIncidentCase(ctx context.Context, input domain.IncidentCaseInput) (domain.IncidentCase, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.IncidentCase{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.IncidentCase{}, err
	}
	checklist, err := marshalIncidentChecklist(input.Checklist)
	if err != nil {
		return domain.IncidentCase{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.IncidentCase{}, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.IncidentCase{}, err
	}
	carID := s.scope.CarID
	if err = validateIncidentLinks(ctx, tx, input, carID); err != nil {
		return domain.IncidentCase{}, err
	}
	now := domain.Timestamp()
	c := domain.IncidentCase{
		CarID: int64(carID), UserID: int64(s.scope.UserID),
		IncidentDate: input.IncidentDate, IncidentType: input.IncidentType, Title: input.Title,
		LocationNote: input.LocationNote, InsurancePolicyID: input.InsurancePolicyID,
		ClaimNumber: input.ClaimNumber, ClaimStatus: input.ClaimStatus,
		EstimatedDamageMinor: input.EstimatedDamageMinor, PayoutMinor: input.PayoutMinor,
		Checklist: input.Checklist, Notes: input.Notes,
		LinkedExpenseID: input.LinkedExpenseID, LinkedServiceLogID: input.LinkedServiceLogID,
		CreatedAt: now, UpdatedAt: now,
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO incident_cases (car_id, user_id, incident_date, incident_type, title, location_note,
			insurance_policy_id, claim_number, claim_status, estimated_damage_minor, payout_minor,
			checklist_json, notes, linked_expense_id, linked_service_log_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		c.CarID, c.UserID, c.IncidentDate, c.IncidentType, c.Title, c.LocationNote,
		c.InsurancePolicyID, c.ClaimNumber, c.ClaimStatus, c.EstimatedDamageMinor, c.PayoutMinor,
		checklist, c.Notes, c.LinkedExpenseID, c.LinkedServiceLogID, c.CreatedAt, c.UpdatedAt).Scan(&c.ID)
	if err != nil {
		return domain.IncidentCase{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.IncidentCase{}, err
	}
	return c, nil
}

func (s *MaintenanceRepo) UpdateIncidentCase(ctx context.Context, id int64, input domain.IncidentCaseInput) (domain.IncidentCase, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.IncidentCase{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.IncidentCase{}, err
	}
	checklist, err := marshalIncidentChecklist(input.Checklist)
	if err != nil {
		return domain.IncidentCase{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.IncidentCase{}, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.IncidentCase{}, err
	}
	carID := s.scope.CarID
	if err = validateIncidentLinks(ctx, tx, input, carID); err != nil {
		return domain.IncidentCase{}, err
	}
	var createdAt string
	err = tx.QueryRowContext(ctx, `
		SELECT created_at FROM incident_cases WHERE id = ? AND car_id = ? AND user_id = ?`,
		id, carID, s.scope.UserID).Scan(&createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.IncidentCase{}, ErrNotFound
	}
	if err != nil {
		return domain.IncidentCase{}, err
	}
	now := domain.Timestamp()
	c := domain.IncidentCase{
		ID: id, CarID: int64(carID), UserID: int64(s.scope.UserID), IncidentDate: input.IncidentDate,
		IncidentType: input.IncidentType, Title: input.Title, LocationNote: input.LocationNote,
		InsurancePolicyID: input.InsurancePolicyID, ClaimNumber: input.ClaimNumber,
		ClaimStatus: input.ClaimStatus, EstimatedDamageMinor: input.EstimatedDamageMinor,
		PayoutMinor: input.PayoutMinor, Checklist: input.Checklist, Notes: input.Notes,
		LinkedExpenseID: input.LinkedExpenseID, LinkedServiceLogID: input.LinkedServiceLogID,
		CreatedAt: createdAt, UpdatedAt: now,
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE incident_cases SET incident_date = ?, incident_type = ?, title = ?, location_note = ?,
			insurance_policy_id = ?, claim_number = ?, claim_status = ?, estimated_damage_minor = ?,
			payout_minor = ?, checklist_json = ?, notes = ?, linked_expense_id = ?,
			linked_service_log_id = ?, updated_at = ?
		WHERE id = ? AND car_id = ? AND user_id = ?`,
		c.IncidentDate, c.IncidentType, c.Title, c.LocationNote, c.InsurancePolicyID,
		c.ClaimNumber, c.ClaimStatus, c.EstimatedDamageMinor, c.PayoutMinor, checklist,
		c.Notes, c.LinkedExpenseID, c.LinkedServiceLogID, c.UpdatedAt, id, carID, s.scope.UserID)
	if err != nil {
		return domain.IncidentCase{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.IncidentCase{}, err
	}
	return c, nil
}

func (s *MaintenanceRepo) DeleteIncidentCase(ctx context.Context, id int64) ([]string, error) {
	if err := s.requireOwner(ctx); err != nil {
		return nil, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = s.lockCarForWrite(ctx, tx); err != nil {
		return nil, err
	}
	carID := s.scope.CarID
	var exists int
	err = tx.QueryRowContext(ctx, "SELECT 1 FROM incident_cases WHERE id = ? AND car_id = ? AND user_id = ?",
		id, carID, s.scope.UserID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT file_path FROM incident_case_files WHERE case_id = ? AND car_id = ?", id, carID)
	if err != nil {
		return nil, err
	}
	var paths []string
	for rows.Next() {
		var path string
		if err = rows.Scan(&path); err != nil {
			rows.Close()
			return nil, err
		}
		paths = append(paths, path)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	if _, err = tx.ExecContext(ctx, "DELETE FROM incident_cases WHERE id = ? AND car_id = ? AND user_id = ?",
		id, carID, s.scope.UserID); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return paths, nil
}

func requireIncidentCase(ctx context.Context, db rowQuerier, carID domain.CarID, userID domain.UserID, caseID int64) error {
	var exists int
	err := db.QueryRowContext(ctx, "SELECT 1 FROM incident_cases WHERE id = ? AND car_id = ? AND user_id = ?",
		caseID, carID, userID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (s *MaintenanceRepo) IncidentCaseFiles(ctx context.Context, caseID int64) ([]domain.IncidentCaseFile, error) {
	if err := s.requireOwner(ctx); err != nil {
		return nil, err
	}
	if err := requireIncidentCase(ctx, s.DB, s.scope.CarID, s.scope.UserID, caseID); err != nil {
		return nil, err
	}
	return queryItems(ctx, s.DB, scanIncidentCaseFile, `
		SELECT `+incidentCaseFileColumns+` FROM incident_case_files
		WHERE case_id = ? AND car_id = ? ORDER BY created_at DESC, id DESC`, caseID, s.scope.CarID)
}

func (s *MaintenanceRepo) IncidentCaseFile(ctx context.Context, caseID, fileID int64) (domain.IncidentCaseFile, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.IncidentCaseFile{}, err
	}
	return scanIncidentCaseFile(s.DB.QueryRowContext(ctx, `
		SELECT f.id, f.case_id, f.car_id, f.file_path, f.original_name, f.mime_type, f.size_bytes, f.created_at
		FROM incident_case_files f JOIN incident_cases i ON i.id = f.case_id AND i.car_id = f.car_id
		WHERE f.id = ? AND f.case_id = ? AND f.car_id = ? AND i.user_id = ?`,
		fileID, caseID, s.scope.CarID, s.scope.UserID))
}

func (s *MaintenanceRepo) AddIncidentCaseFile(ctx context.Context, caseID int64, file domain.IncidentCaseFile) (domain.IncidentCaseFile, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.IncidentCaseFile{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.IncidentCaseFile{}, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.IncidentCaseFile{}, err
	}
	carID := s.scope.CarID
	if err = requireIncidentCase(ctx, tx, carID, s.scope.UserID, caseID); err != nil {
		return domain.IncidentCaseFile{}, err
	}
	if err := s.checkMediaQuota(ctx, tx, file.SizeBytes, 1, false); err != nil {
		return domain.IncidentCaseFile{}, err
	}
	file.CaseID = caseID
	file.CarID = int64(carID)
	file.CreatedAt = domain.Timestamp()
	err = tx.QueryRowContext(ctx, `
		INSERT INTO incident_case_files (case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		file.CaseID, file.CarID, file.FilePath, file.OriginalName, file.MimeType, file.SizeBytes, file.CreatedAt).
		Scan(&file.ID)
	if err != nil {
		return domain.IncidentCaseFile{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.IncidentCaseFile{}, err
	}
	return file, nil
}

func (s *MaintenanceRepo) DeleteIncidentCaseFile(ctx context.Context, caseID, fileID int64) (string, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if err = s.lockCarForWrite(ctx, tx); err != nil {
		return "", err
	}
	var path string
	err = tx.QueryRowContext(ctx, `
		DELETE FROM incident_case_files
		WHERE id = ? AND case_id = ? AND car_id = ?
		  AND EXISTS (SELECT 1 FROM incident_cases i WHERE i.id = incident_case_files.case_id
		              AND i.car_id = ? AND i.user_id = ?)
		RETURNING file_path`, fileID, caseID, s.scope.CarID, s.scope.CarID, s.scope.UserID).Scan(&path)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if err = tx.Commit(); err != nil {
		return "", err
	}
	return path, nil
}

func (s *MaintenanceRepo) IncidentDossier(ctx context.Context, id int64) (domain.IncidentDossier, error) {
	c, err := s.IncidentCase(ctx, id)
	if err != nil {
		return domain.IncidentDossier{}, err
	}
	files, err := s.IncidentCaseFiles(ctx, id)
	if err != nil {
		return domain.IncidentDossier{}, err
	}
	dossier := domain.IncidentDossier{
		GeneratedAt: domain.Timestamp(), Incident: c,
		ChecklistProgress: domain.IncidentChecklistStatus(c.Checklist),
		Files:             files,
	}
	if dossier.Files == nil {
		dossier.Files = []domain.IncidentCaseFile{}
	}
	if c.InsurancePolicyID != nil {
		var p domain.IncidentPolicyRef
		err = s.DB.QueryRowContext(ctx, `
			SELECT id, company, policy_number, kind, start_date, end_date
			FROM insurance_policies WHERE id = ? AND car_id = ?`,
			*c.InsurancePolicyID, s.scope.CarID).Scan(&p.ID, &p.Company, &p.PolicyNumber, &p.Kind, &p.StartDate, &p.EndDate)
		if err == nil {
			dossier.Policy = &p
		} else if !errors.Is(err, sql.ErrNoRows) {
			return domain.IncidentDossier{}, err
		}
	}
	if c.LinkedExpenseID != nil {
		var e domain.IncidentExpenseSummary
		err = s.DB.QueryRowContext(ctx, `
			SELECT id, entry_date, category, amount_kopecks, ledger_currency
			FROM expenses WHERE id = ? AND car_id = ?`,
			*c.LinkedExpenseID, s.scope.CarID).Scan(&e.ID, &e.EntryDate, &e.Category, &e.AmountKopecks, &e.LedgerCurrency)
		if err == nil {
			dossier.LinkedExpense = &e
		} else if !errors.Is(err, sql.ErrNoRows) {
			return domain.IncidentDossier{}, err
		}
	}
	if c.LinkedServiceLogID != nil {
		var l domain.IncidentServiceSummary
		err = s.DB.QueryRowContext(ctx, `
			SELECT id, kind, title, done_date, odometer_km, amount_kopecks
			FROM service_logs WHERE id = ? AND car_id = ?`,
			*c.LinkedServiceLogID, s.scope.CarID).Scan(&l.ID, &l.Kind, &l.Title, &l.DoneDate, &l.OdometerKm, &l.AmountKopecks)
		if err == nil {
			dossier.LinkedService = &l
		} else if !errors.Is(err, sql.ErrNoRows) {
			return domain.IncidentDossier{}, err
		}
	}
	return dossier, nil
}
