package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

var ErrCheatSheetConflict = errors.New("cheat sheet conflict")

func (s *CarStore) CarCheatSheet(ctx context.Context) (domain.CarCheatSheet, error) {
	return queryCarCheatSheet(ctx, s.DB, s.scope.CarID)
}

func queryCarCheatSheet(ctx context.Context, db carQuerier, carID domain.CarID) (domain.CarCheatSheet, error) {
	var dataJSON, updatedAt string
	err := db.QueryRowContext(ctx, `
		SELECT data_json, updated_at FROM car_cheat_sheets WHERE car_id = ?`, carID).Scan(&dataJSON, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		var exists int
		if err := db.QueryRowContext(ctx, `SELECT 1 FROM cars WHERE id = ?`, carID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
			return domain.CarCheatSheet{}, ErrNotFound
		} else if err != nil {
			return domain.CarCheatSheet{}, err
		}
		return domain.CarCheatSheet{}, nil
	}
	if err != nil {
		return domain.CarCheatSheet{}, err
	}
	var sheet domain.CarCheatSheet
	if err := json.Unmarshal([]byte(dataJSON), &sheet); err != nil {
		return domain.CarCheatSheet{}, err
	}
	sheet.UpdatedAt = &updatedAt
	return sheet, nil
}

func (s *CarStore) SaveCarCheatSheet(ctx context.Context, sheet domain.CarCheatSheet) (domain.CarCheatSheet, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.CarCheatSheet{}, err
	}
	expectedUpdatedAt := sheet.UpdatedAt
	sheet.UpdatedAt = nil
	if err := domain.NormalizeCarCheatSheet(&sheet); err != nil {
		return domain.CarCheatSheet{}, err
	}
	raw, err := json.Marshal(sheet)
	if err != nil {
		return domain.CarCheatSheet{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.CarCheatSheet{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.CarCheatSheet{}, err
	}
	var currentUpdatedAt string
	err = tx.QueryRowContext(ctx, `SELECT updated_at FROM car_cheat_sheets WHERE car_id = ?`, s.scope.CarID).Scan(&currentUpdatedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return domain.CarCheatSheet{}, err
	}
	if expectedUpdatedAt != nil && *expectedUpdatedAt != currentUpdatedAt {
		return domain.CarCheatSheet{}, ErrCheatSheetConflict
	}
	now := time.Now().UTC()
	updatedAt := now.Format(time.RFC3339Nano)
	if updatedAt == currentUpdatedAt {
		updatedAt = now.Add(time.Nanosecond).Format(time.RFC3339Nano)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO car_cheat_sheets (car_id, data_json, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(car_id) DO UPDATE SET
			data_json = excluded.data_json,
			updated_at = excluded.updated_at`,
		s.scope.CarID, string(raw), updatedAt); err != nil {
		return domain.CarCheatSheet{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.CarCheatSheet{}, err
	}
	sheet.UpdatedAt = &updatedAt
	return sheet, nil
}
