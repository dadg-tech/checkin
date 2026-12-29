package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"

	"checkin/server/internal/domain"
)

type MCPPartPatch struct {
	Zone         *domain.ServiceZone
	Name         *string
	SKU          *string
	Manufacturer *string
	Side         *string
	Axle         *string
	PurchaseURL  *string
	ServiceLogID *int64
	Amount       *domain.Kopecks
}

func (p MCPPartPatch) empty() bool {
	return p.Zone == nil && p.Name == nil && p.SKU == nil && p.Manufacturer == nil &&
		p.Side == nil && p.Axle == nil && p.PurchaseURL == nil && p.ServiceLogID == nil && p.Amount == nil
}

func (patch MCPPartPatch) applyCandidate(candidate *PartCandidateInput) {
	if patch.Zone != nil {
		candidate.Zone = *patch.Zone
	}
	if patch.Name != nil {
		candidate.Name = *patch.Name
	}
	if patch.SKU != nil {
		candidate.SKU = *patch.SKU
	}
	if patch.Manufacturer != nil {
		candidate.Manufacturer = *patch.Manufacturer
	}
	if patch.Side != nil {
		candidate.Side = *patch.Side
	}
	if patch.Axle != nil {
		candidate.Axle = *patch.Axle
	}
	if patch.PurchaseURL != nil {
		candidate.PurchaseURL = *patch.PurchaseURL
	}
}

func (p PartInput) candidateFields() PartCandidateInput {
	return PartCandidateInput{
		Zone: p.Zone, Name: p.Name, SKU: p.SKU, PurchaseURL: p.PurchaseURL,
		Manufacturer: p.Manufacturer, Side: p.Side, Axle: p.Axle,
	}
}

func (p PartCandidateInput) installed(serviceLogID int64, amount *domain.Kopecks) PartInput {
	return PartInput{
		ServiceLogID: serviceLogID, Amount: amount, Zone: p.Zone, Name: p.Name, SKU: p.SKU,
		PurchaseURL: p.PurchaseURL, Manufacturer: p.Manufacturer, Side: p.Side, Axle: p.Axle,
	}
}

func (s *MCPRepo) MCPAddInstalledPart(ctx context.Context, input PartInput, key string) (string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", false, err
	}
	id := newRecordUUID()
	candidate := input.candidateFields()
	if err := candidate.validate(id); err != nil {
		return "", false, err
	}
	input = candidate.installed(input.ServiceLogID, input.Amount)

	_, applied, err := s.mcpActionWithResultKey(ctx, key, 0, input, &id, func(tx *sql.Tx) (int64, error) {
		return 0, s.savePartTx(ctx, tx, id, input)
	})
	return id, applied, err
}

func (s *MCPRepo) MCPAddPartCandidate(ctx context.Context, input PartCandidateInput, key string) (string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", false, err
	}
	id := newRecordUUID()
	if err := input.validate(id); err != nil {
		return "", false, err
	}
	_, applied, err := s.mcpActionWithResultKey(ctx, key, 0, input, &id, func(tx *sql.Tx) (int64, error) {
		position := partPositionKey(input.Name, input.Side, input.Axle)
		if err := insertPartCandidate(ctx, tx, s.scope.CarID, id, input, position, "ON CONFLICT DO NOTHING"); err != nil {
			return 0, err
		}
		var savedID string
		if err := tx.QueryRowContext(ctx, `SELECT id FROM part_candidates
			WHERE car_id = ? AND zone = ? AND name_key = ? AND manufacturer = ? AND sku = ?`,
			s.scope.CarID, input.Zone, position, input.Manufacturer, input.SKU).Scan(&savedID); err != nil {
			return 0, err
		}
		if savedID != id {
			return 0, &domain.ValidationError{Field: "sku", Message: "Такая деталь уже есть в плане покупок."}
		}
		return 0, nil
	})
	return id, applied, err
}

func (s *MCPRepo) MCPUpdatePart(ctx context.Context, id string, patch MCPPartPatch, key string) (string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", false, err
	}
	if patch.empty() {
		return "", false, &domain.ValidationError{Field: "partId", Message: "Укажите хотя бы одно поле для изменения."}
	}
	if !partID.MatchString(id) {
		return "", false, &domain.ValidationError{Field: "partId", Message: "Некорректный идентификатор детали."}
	}
	input := struct {
		ID    string
		Patch MCPPartPatch
	}{id, patch}
	_, applied, err := s.mcpActionWithResultKey(ctx, key, 0, input, &id, func(tx *sql.Tx) (int64, error) {
		var installed PartInput
		err := tx.QueryRowContext(ctx, `
			SELECT service_log_id, zone, name, sku, amount_kopecks, purchase_url, manufacturer, side, axle
			FROM installed_parts WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(
			&installed.ServiceLogID, &installed.Zone, &installed.Name, &installed.SKU, &installed.Amount,
			&installed.PurchaseURL, &installed.Manufacturer, &installed.Side, &installed.Axle)
		if err == nil {
			candidate := installed.candidateFields()
			patch.applyCandidate(&candidate)
			installed = candidate.installed(installed.ServiceLogID, installed.Amount)
			if patch.ServiceLogID != nil {
				installed.ServiceLogID = *patch.ServiceLogID
			}
			if patch.Amount != nil {
				installed.Amount = patch.Amount
			}
			return 0, s.savePartTx(ctx, tx, id, installed)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
		if patch.ServiceLogID != nil || patch.Amount != nil {
			return 0, &domain.ValidationError{Field: "serviceLogId", Message: "Цену и работу указывают только для установленной детали."}
		}
		candidate, err := partCandidateByID(ctx, tx, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		patch.applyCandidate(&candidate.PartCandidateInput)
		if err := candidate.validate(id); err != nil {
			return 0, err
		}
		position := partPositionKey(candidate.Name, candidate.Side, candidate.Axle)
		var conflict bool
		if err = tx.QueryRowContext(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM part_candidates
				WHERE car_id = ? AND id <> ? AND zone = ? AND name_key = ? AND manufacturer = ? AND sku = ?
			)`, s.scope.CarID, id, candidate.Zone, position, candidate.Manufacturer, candidate.SKU).Scan(&conflict); err != nil {
			return 0, err
		}
		if conflict {
			return 0, &domain.ValidationError{Field: "name", Message: "Такая деталь уже есть в плане."}
		}
		_, err = tx.ExecContext(ctx, `
			UPDATE part_candidates
			SET zone = ?, name = ?, name_key = ?, side = ?, axle = ?, manufacturer = ?, sku = ?, purchase_url = ?
			WHERE car_id = ? AND id = ?`,
			candidate.Zone, candidate.Name, position, candidate.Side, candidate.Axle,
			candidate.Manufacturer, candidate.SKU, candidate.PurchaseURL, s.scope.CarID, id)
		return 0, err
	})
	if err != nil {
		return "", false, err
	}
	return id, applied, nil
}

func (s *MCPRepo) MCPMarkPartPurchased(ctx context.Context, id string, serviceLogID *int64, amount *domain.Kopecks, key string) (string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", false, err
	}
	if !partID.MatchString(id) {
		return "", false, &domain.ValidationError{Field: "partId", Message: "Некорректный идентификатор детали."}
	}
	if amount != nil && serviceLogID == nil {
		return "", false, &domain.ValidationError{Field: "serviceLogId", Message: "Для цены укажите выполненную работу."}
	}
	input := struct {
		ID           string
		ServiceLogID *int64
		Amount       *domain.Kopecks
	}{id, serviceLogID, amount}
	_, applied, err := s.mcpActionWithResultKey(ctx, key, 0, input, &id, func(tx *sql.Tx) (int64, error) {
		candidate, err := partCandidateByID(ctx, tx, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		if serviceLogID != nil {
			var exists bool
			if err = tx.QueryRowContext(ctx, `
				SELECT EXISTS (SELECT 1 FROM installed_parts WHERE car_id = ? AND id = ?)`,
				s.scope.CarID, id).Scan(&exists); err != nil {
				return 0, err
			}
			if exists {
				return 0, &domain.ValidationError{Field: "partId", Message: "Установленная деталь с таким ID уже есть."}
			}
			part := candidate.installed(*serviceLogID, amount)
			if err := s.savePartTx(ctx, tx, id, part); err != nil {
				return 0, err
			}
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM part_candidates WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
		return 0, err
	})
	if err != nil {
		return "", false, err
	}
	return id, applied, nil
}

type MCPWarrantyPatch struct {
	ExpenseID    *int64
	ServiceLogID *int64
	Title        *string
	StartDate    *string
	Months       *int64
	StartKm      *int64
	DistanceKm   *int64
}

func (p MCPWarrantyPatch) empty() bool {
	return p.ExpenseID == nil && p.ServiceLogID == nil && p.Title == nil && p.StartDate == nil &&
		p.Months == nil && p.StartKm == nil && p.DistanceKm == nil
}

func (s *MCPRepo) MCPAddWarranty(ctx context.Context, input domain.WarrantyInput, key, today string) (string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", false, err
	}
	id := newRecordUUID()
	if err := input.Validate(id, today); err != nil {
		return "", false, err
	}
	_, applied, err := s.mcpActionWithResultKey(ctx, key, 0, input, &id, func(tx *sql.Tx) (int64, error) {
		return 0, saveWarrantyTx(ctx, tx, s.scope.CarID, id, input, today)
	})
	return id, applied, err
}

func (s *MCPRepo) MCPUpdateWarranty(ctx context.Context, id string, patch MCPWarrantyPatch, key, today string) (string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", false, err
	}
	if patch.empty() {
		return "", false, &domain.ValidationError{Field: "warrantyId", Message: "Укажите хотя бы одно поле для изменения."}
	}
	if !partID.MatchString(id) {
		return "", false, &domain.ValidationError{Field: "warrantyId", Message: "Некорректный идентификатор гарантии."}
	}
	input := struct {
		ID    string
		Patch MCPWarrantyPatch
	}{id, patch}
	_, applied, err := s.mcpActionWithResultKey(ctx, key, 0, input, &id, func(tx *sql.Tx) (int64, error) {
		var w domain.WarrantyInput
		err := tx.QueryRowContext(ctx, `
			SELECT expense_id, service_log_id, title, start_date, months, start_km, distance_km
			FROM warranties WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(
			&w.ExpenseID, &w.ServiceLogID, &w.Title, &w.StartDate, &w.Months, &w.StartKm, &w.DistanceKm)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if patch.ExpenseID != nil && (w.ExpenseID == nil || *w.ExpenseID != *patch.ExpenseID) {
			return 0, &domain.ValidationError{Field: "expenseId", Message: "Привязку гарантии нельзя изменить."}
		}
		if patch.ServiceLogID != nil && (w.ServiceLogID == nil || *w.ServiceLogID != *patch.ServiceLogID) {
			return 0, &domain.ValidationError{Field: "serviceLogId", Message: "Привязку гарантии нельзя изменить."}
		}
		if patch.Title != nil {
			w.Title = strings.TrimSpace(*patch.Title)
		}
		if patch.StartDate != nil {
			w.StartDate = strings.TrimSpace(*patch.StartDate)
		}
		if patch.Months != nil {
			w.Months = *patch.Months
		}
		if patch.StartKm != nil {
			w.StartKm = patch.StartKm
		}
		if patch.DistanceKm != nil {
			w.DistanceKm = patch.DistanceKm
		}
		if err := w.Validate(id, today); err != nil {
			return 0, err
		}
		return 0, saveWarrantyTx(ctx, tx, s.scope.CarID, id, w, today)
	})
	if err != nil {
		return "", false, err
	}
	return id, applied, nil
}

func (s *MCPRepo) MCPCreateInspectionChecklist(ctx context.Context, checklist domain.Checklist, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	template := domain.InspectionTemplate{Checklist: checklist}
	if err := template.Validate(); err != nil {
		return 0, false, err
	}
	input := struct {
		Name  string
		Items []string
	}{template.Name, template.Items}
	return s.mcpAction(ctx, key, 0, input, func(tx *sql.Tx) (int64, error) {
		raw, err := json.Marshal(template.Checklist)
		if err != nil {
			return 0, err
		}
		var id int64
		err = tx.QueryRowContext(ctx, insertInspectionTemplateSQL+" RETURNING id", s.scope.CarID, string(raw), key).Scan(&id)
		return id, err
	})
}

func (s *MCPRepo) MCPCompleteInspection(ctx context.Context, templateID int64, failed []int, key, today string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if templateID <= 0 {
		return 0, false, &domain.ValidationError{Field: "templateId", Message: "Выберите шаблон осмотра."}
	}
	if failed == nil {
		return 0, false, &domain.ValidationError{Field: "failedIndexes", Message: "Передайте список пунктов с отметкой «Не ОК»."}
	}
	failed = append([]int{}, failed...)
	sort.Ints(failed)
	input := struct{ Failed []int }{failed}
	return s.mcpAction(ctx, key, templateID, input, func(tx *sql.Tx) (int64, error) {
		var raw []byte
		err := tx.QueryRowContext(ctx, `
			SELECT checklist FROM inspection_templates WHERE car_id = ? AND id = ?`,
			s.scope.CarID, templateID).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		template := domain.InspectionTemplate{ID: templateID}
		if err = json.Unmarshal(raw, &template.Checklist); err != nil {
			return 0, err
		}
		if err = template.ValidateInspection(failed); err != nil {
			return 0, err
		}
		var odometer *int64
		err = tx.QueryRowContext(ctx, `SELECT NULLIF(odometer_km, 0) FROM cars WHERE id = ?`, s.scope.CarID).Scan(&odometer)
		if err != nil {
			return 0, err
		}
		result := domain.Inspection{
			Date: today, OdometerKm: odometer,
			InspectionReport: domain.InspectionReport{Checklist: template.Checklist},
		}
		err = insertInspection(ctx, tx, s.scope.CarID, templateID, &result, failed, key)
		return result.ID, err
	})
}

func (s *MCPRepo) MCPAddSymptom(ctx context.Context, entry domain.Symptom, key string, zones []domain.ServiceZone) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	entry.ID = 0
	entry.Note = strings.TrimSpace(entry.Note)
	entry.FilePath, entry.ContentType, entry.FileDigest = "", "", nil
	if entry.Date == "" {
		entry.Date = domain.Today()
	}
	if err := domain.ValidateSymptom(entry); err != nil {
		return 0, false, err
	}
	if entry.Date > domain.MaxClientToday() {
		return 0, false, &domain.ValidationError{Field: "date", Message: "Дата не может быть в будущем."}
	}
	if len(zones) > 0 {
		if err := domain.ValidateServiceZones(zones); err != nil {
			return 0, false, err
		}
	}
	input := struct {
		Entry domain.Symptom
		Zones []domain.ServiceZone
	}{entry, zones}
	return s.mcpAction(ctx, key, 0, input, func(tx *sql.Tx) (int64, error) {
		if err := tx.QueryRowContext(ctx, `SELECT NULLIF(odometer_km, 0) FROM cars WHERE id = ?`, s.scope.CarID).Scan(&entry.OdometerKm); err != nil {
			return 0, err
		}
		saved, _, err := s.insertSymptom(ctx, tx, entry, key)
		if err != nil {
			return 0, err
		}
		if len(zones) > 0 {
			if err = setServiceZones(ctx, tx, s.isPG(), s.scope.CarID, "symptom", saved.ID, zones); err != nil {
				return 0, err
			}
		}
		return saved.ID, nil
	})
}

type MCPSymptomPatch struct {
	Note       *string
	Date       *string
	OdometerKm *int64
	Zones      *[]domain.ServiceZone
}

func (p MCPSymptomPatch) empty() bool {
	return p.Note == nil && p.Date == nil && p.OdometerKm == nil && p.Zones == nil
}

func (s *MCPRepo) MCPUpdateSymptom(ctx context.Context, id int64, patch MCPSymptomPatch, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if patch.empty() {
		return 0, false, &domain.ValidationError{Field: "symptom", Message: "Укажите хотя бы одно поле для изменения."}
	}
	return s.mcpAction(ctx, key, id, patch, func(tx *sql.Tx) (int64, error) {
		entry, err := symptomByID(ctx, tx, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		if patch.Note != nil {
			entry.Note = strings.TrimSpace(*patch.Note)
		}
		if patch.Date != nil {
			entry.Date = strings.TrimSpace(*patch.Date)
		}
		if patch.OdometerKm != nil {
			entry.OdometerKm = patch.OdometerKm
		}
		if err := domain.ValidateSymptom(entry); err != nil {
			return 0, err
		}
		if entry.Date > domain.MaxClientToday() {
			return 0, &domain.ValidationError{Field: "date", Message: "Дата не может быть в будущем."}
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE symptoms SET recorded_date = ?, odometer_km = ?, note = ?
			WHERE car_id = ? AND id = ?`, entry.Date, entry.OdometerKm, entry.Note, s.scope.CarID, id); err != nil {
			return 0, err
		}
		if patch.Zones != nil {
			if err := setServiceZones(ctx, tx, s.isPG(), s.scope.CarID, "symptom", id, *patch.Zones); err != nil {
				return 0, err
			}
		}
		return id, nil
	})
}
