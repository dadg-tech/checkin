package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

type PartCandidate struct {
	PartCandidateInput
	ID      string `json:"id"`
	SavedAt string `json:"savedAt"`
}

type partCandidateIDConflict struct {
	*domain.ValidationError
}

func (e *partCandidateIDConflict) Unwrap() error {
	return e.ValidationError
}

const partCandidateColumns = "id, zone, name, side, axle, manufacturer, sku, purchase_url, saved_at, amount_kopecks, tier"

func scanPartCandidate(row scanner) (PartCandidate, error) {
	var p PartCandidate
	err := row.Scan(&p.ID, &p.Zone, &p.Name, &p.Side, &p.Axle, &p.Manufacturer, &p.SKU, &p.PurchaseURL, &p.SavedAt, &p.Amount, &p.Tier)
	return p, err
}

func partCandidateByID(ctx context.Context, db rowQuerier, carID domain.CarID, id string) (PartCandidate, error) {
	p, err := scanPartCandidate(db.QueryRowContext(ctx, "SELECT "+partCandidateColumns+" FROM part_candidates WHERE car_id = ? AND id = ?", carID, id))
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return p, err
}

func insertPartCandidate(ctx context.Context, tx *sql.Tx, carID domain.CarID, id string, p PartCandidateInput, position, onConflict string, conflictArgs ...any) error {
	args := []any{carID, id, p.Zone, p.Name, position, p.Side, p.Axle, p.Manufacturer, p.SKU, p.PurchaseURL, domain.Timestamp(), p.Amount, p.Tier}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO part_candidates (car_id, id, zone, name, name_key, side, axle, manufacturer, sku, purchase_url, saved_at, amount_kopecks, tier)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) `+onConflict, append(args, conflictArgs...)...)
	return err
}

func (s *MaintenanceRepo) PartsPlan(ctx context.Context) ([]PartCandidate, error) {
	if err := s.requireOwner(ctx); err != nil {
		return nil, err
	}
	return queryItems(ctx, s.DB, scanPartCandidate, `
		SELECT `+partCandidateColumns+`
		FROM part_candidates WHERE car_id = (SELECT id FROM cars WHERE id = ? AND user_id = ?)
		ORDER BY saved_at DESC, id`, s.scope.CarID, s.scope.UserID)
}

// Updates keep the original ID and date. Product identity uses the exact brand and SKU.
func (s *MaintenanceRepo) SavePartCandidate(ctx context.Context, id string, p PartCandidateInput) error {
	return s.savePartCandidate(ctx, id, p, true)
}

func (s *MaintenanceRepo) savePartCandidate(ctx context.Context, id string, p PartCandidateInput, updateOptions bool) error {
	return s.writePart(ctx, func(tx *sql.Tx) error {
		if err := p.validate(id); err != nil {
			return err
		}
		key := partPositionKey(p.Name, p.Side, p.Axle)
		var conflict bool
		err := tx.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM part_candidates WHERE car_id = ? AND id = ?
				AND (zone, name_key, manufacturer, sku) <> (?, ?, ?, ?))`,
			s.scope.CarID, id, p.Zone, key, p.Manufacturer, p.SKU).Scan(&conflict)
		if err != nil {
			return err
		}
		if conflict {
			return &partCandidateIDConflict{&domain.ValidationError{Field: "id", Message: "Этот идентификатор уже занят другой деталью."}}
		}
		const onIdentityConflict = "ON CONFLICT (car_id, zone, name_key, manufacturer, sku)"
		if !updateOptions {
			return insertPartCandidate(ctx, tx, s.scope.CarID, id, p, key, onIdentityConflict+" DO NOTHING")
		}
		return insertPartCandidate(ctx, tx, s.scope.CarID, id, p, key, onIdentityConflict+` DO UPDATE SET
			purchase_url = CASE WHEN ? THEN excluded.purchase_url ELSE part_candidates.purchase_url END,
			amount_kopecks = CASE WHEN ? THEN excluded.amount_kopecks ELSE part_candidates.amount_kopecks END,
			tier = CASE WHEN ? THEN excluded.tier ELSE part_candidates.tier END`,
			p.PurchaseURLSet || p.PurchaseURL != "", p.AmountSet || p.Amount != nil, p.TierSet || p.Tier != "")
	})
}

func (s *MaintenanceRepo) SaveImportedPartCandidate(ctx context.Context, id string, p PartCandidateInput) error {
	err := s.savePartCandidate(ctx, id, p, false)
	var conflict *partCandidateIDConflict
	if errors.As(err, &conflict) {
		return s.savePartCandidate(ctx, newRecordUUID(), p, false)
	}
	return err
}

func (s *MaintenanceRepo) DeletePartCandidate(ctx context.Context, id string) error {
	return s.writePart(ctx, func(tx *sql.Tx) error {
		if !partID.MatchString(id) {
			return &domain.ValidationError{Field: "id", Message: "Некорректный идентификатор детали."}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE part_price_quotes SET part_plan_id = NULL WHERE car_id = ? AND part_plan_id = ?", s.scope.CarID, id); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM part_candidates WHERE car_id = ? AND id = ?", s.scope.CarID, id)
		return err
	})
}
