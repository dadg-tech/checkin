package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

// SavedPlaces returns the caller's own private saved places for this car.
// The table is keyed by actor and car, so family members never share pins.
func (s *CarRepo) SavedPlaces(ctx context.Context) (domain.SavedPlaces, error) {
	places, updatedAt, err := s.savedPlaces(ctx, s.DB)
	if err != nil {
		return domain.SavedPlaces{}, err
	}
	return domain.SavedPlaces{Places: places, UpdatedAt: updatedAt}, nil
}

func (s *CarRepo) savedPlaces(ctx context.Context, db carQuerier) ([]domain.SavedPlace, *string, error) {
	var raw, updatedAt string
	err := db.QueryRowContext(ctx, `
		SELECT places_json, updated_at FROM saved_places WHERE user_id = ? AND car_id = ?`,
		s.mobileActor(), s.scope.CarID).Scan(&raw, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return []domain.SavedPlace{}, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	var places []domain.SavedPlace
	if err := json.Unmarshal([]byte(raw), &places); err != nil {
		return nil, nil, err
	}
	if places == nil {
		places = []domain.SavedPlace{}
	}
	domain.NormalizeSavedPlaceIDs(places)
	return places, &updatedAt, nil
}

// SavedPlaceHistory includes the most recent records and any older records
// linked by this actor. The final car filter also applies to client-supplied IDs.
func (s *CarRepo) SavedPlaceHistory(ctx context.Context) (domain.SavedPlaceHistory, error) {
	saved, err := s.SavedPlaces(ctx)
	if err != nil {
		return domain.SavedPlaceHistory{}, err
	}
	expenseIDs, logIDs := []int64{}, []int64{}
	for _, place := range saved.Places {
		expenseIDs = append(expenseIDs, place.ExpenseIDs...)
		logIDs = append(logIDs, place.ServiceLogIDs...)
	}
	expenses, err := querySavedPlaceHistory(ctx, s, expenseIDs, `
		SELECT `+expenseSelectCols(s.isPG())+` FROM expenses e
		WHERE e.car_id = ?1 AND e.id IN (
			SELECT id FROM (SELECT id FROM expenses WHERE car_id = ?1
				AND category IN ('fuel', 'service', 'parking')
				ORDER BY entry_date DESC, id DESC LIMIT 200) AS recent
			UNION ALL `+sqlJSONInInts(s.isPG(), "?2")+`
		)
		ORDER BY e.entry_date DESC, e.id DESC`, scanExpenseList)
	if err != nil {
		return domain.SavedPlaceHistory{}, err
	}
	logs, err := querySavedPlaceHistory(ctx, s, logIDs, `
		SELECT `+logSelectCols(s.isPG())+` FROM service_logs sl
		WHERE sl.car_id = ?1 AND sl.id IN (
			SELECT id FROM (SELECT id FROM service_logs WHERE car_id = ?1
				ORDER BY done_date DESC, id DESC LIMIT 200) AS recent
			UNION ALL `+sqlJSONInInts(s.isPG(), "?2")+`
		)
		ORDER BY sl.done_date DESC, sl.id DESC`, scanServiceLogList)
	if err != nil {
		return domain.SavedPlaceHistory{}, err
	}
	return domain.SavedPlaceHistory{Expenses: expenses, ServiceLogs: logs}, nil
}

func querySavedPlaceHistory[T any](ctx context.Context, s *CarRepo, ids []int64, query string, scan func(*sql.Rows) ([]T, error)) ([]T, error) {
	// A single JSON parameter keeps the query within both engines' bind limits.
	linked, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.QueryContext(ctx, query, s.scope.CarID, string(linked))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scan(rows)
}

// SaveSavedPlaces replaces the caller's private list, or performs a three-way
// merge when base is supplied. Independent edits, additions and deletions are
// preserved; conflicts keep the server's pin or record link.
func (s *CarRepo) SaveSavedPlaces(ctx context.Context, places, base []domain.SavedPlace, merge bool) (domain.SavedPlaces, error) {
	if places == nil {
		places = []domain.SavedPlace{}
	}
	if err := domain.ValidateSavedPlaces(places); err != nil {
		return domain.SavedPlaces{}, err
	}
	domain.NormalizeSavedPlaceIDs(places)
	if merge {
		if base == nil {
			base = []domain.SavedPlace{}
		}
		if err := domain.ValidateSavedPlaces(base); err != nil {
			return domain.SavedPlaces{}, err
		}
		domain.NormalizeSavedPlaceIDs(base)
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.SavedPlaces{}, err
	}
	defer tx.Rollback()
	// Saved places are private to the caller, so any member who can write keeps a list.
	if err := requireActiveFuelCarTx(ctx, s.carCore, tx); err != nil {
		return domain.SavedPlaces{}, err
	}
	current, _, err := s.savedPlaces(ctx, tx)
	if err != nil {
		return domain.SavedPlaces{}, err
	}
	if err := domain.ValidateSavedPlaceLinks(places, current); err != nil {
		return domain.SavedPlaces{}, err
	}
	var conflicts []domain.SavedPlaceConflict
	if merge {
		places, conflicts = domain.MergeSavedPlaces(base, places, current)
		if len(places) > domain.MaxSavedPlaces {
			return domain.SavedPlaces{}, &domain.ValidationError{
				Field: "places", Message: "Можно сохранить не больше 500 мест.",
			}
		}
	}
	raw, err := json.Marshal(places)
	if err != nil {
		return domain.SavedPlaces{}, err
	}
	updatedAt := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO saved_places (user_id, car_id, places_json, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id, car_id) DO UPDATE SET
			places_json = excluded.places_json,
			updated_at = excluded.updated_at`,
		s.mobileActor(), s.scope.CarID, string(raw), updatedAt); err != nil {
		return domain.SavedPlaces{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.SavedPlaces{}, err
	}
	return domain.SavedPlaces{Places: places, UpdatedAt: &updatedAt, Conflicts: conflicts}, nil
}
