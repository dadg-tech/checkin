package store

import (
	"context"
	"database/sql"
	"strings"

	"checkin/server/internal/bmwcover"
	"checkin/server/internal/domain"
)

func explicitCover(id *string) *string {
	if id == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*id)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func (s *GarageRepo) SetCovers(manifest bmwcover.Manifest) {
	if s == nil {
		return
	}
	s.covers = manifest
}

func syncCover(ctx context.Context, tx *sql.Tx, covers bmwcover.Manifest, carID domain.CarID, explicit *string) error {
	var state bmwcover.State
	var hasPhoto, pinned int
	err := tx.QueryRowContext(ctx, `
		SELECT name, spec, vin,
		       CASE WHEN photo_path IS NOT NULL AND photo_path <> '' THEN 1 ELSE 0 END,
		       cover_pinned, cover_catalog_id, body_code, cover_source
		FROM cars WHERE id = ?`, carID).Scan(
		&state.Name, &state.Spec, &state.VIN, &hasPhoto, &pinned,
		&state.CatalogID, &state.BodyCode, &state.Source)
	if err != nil {
		if err == sql.ErrNoRows {
			return ErrNotFound
		}
		return err
	}
	state.HasPhoto = hasPhoto == 1
	state.Pinned = pinned == 1
	next, err := covers.Apply(state, explicit)
	if err != nil {
		return err
	}
	pin := 0
	if next.Pinned {
		pin = 1
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE cars
		SET body_code = ?, cover_catalog_id = ?, cover_source = ?, cover_pinned = ?
		WHERE id = ?`, next.BodyCode, next.CatalogID, next.Source, pin, carID)
	return err
}
