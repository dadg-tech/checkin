package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

const defaultCalendarFeedName = "Чек-ин — гараж"

type CalendarFeedFilters struct {
	IncludeMaintenance bool `json:"includeMaintenance"`
	IncludeInsurance   bool `json:"includeInsurance"`
	IncludeWarranties  bool `json:"includeWarranties"`
	IncludeTires       bool `json:"includeTires"`
	IncludeTax         bool `json:"includeTax"`
}

func defaultCalendarFeedFilters() CalendarFeedFilters {
	return CalendarFeedFilters{
		IncludeMaintenance: true,
		IncludeInsurance:   true,
		IncludeWarranties:  true,
		IncludeTires:       true,
		IncludeTax:         true,
	}
}

type CalendarFeedState struct {
	Active    bool                `json:"active"`
	CarID     *domain.CarID       `json:"carId"`
	Filters   CalendarFeedFilters `json:"filters"`
	CreatedAt *string             `json:"createdAt"`
	UpdatedAt *string             `json:"updatedAt"`
}

type CalendarFeedCreated struct {
	Token string
	State CalendarFeedState
}

type calendarFeedRow struct {
	UserID      int64         `db:"user_id"`
	CarID       sql.NullInt64 `db:"car_id"`
	Maintenance int           `db:"include_maintenance"`
	Insurance   int           `db:"include_insurance"`
	Warranties  int           `db:"include_warranties"`
	Tires       int           `db:"include_tires"`
	Tax         int           `db:"include_tax"`
	CreatedAt   int64         `db:"created_at"`
	UpdatedAt   int64         `db:"updated_at"`
}

func (r calendarFeedRow) carID() *domain.CarID {
	return calendarFeedCarID(r.CarID)
}

func (r calendarFeedRow) filters() CalendarFeedFilters {
	return CalendarFeedFilters{
		IncludeMaintenance: r.Maintenance == 1,
		IncludeInsurance:   r.Insurance == 1,
		IncludeWarranties:  r.Warranties == 1,
		IncludeTires:       r.Tires == 1,
		IncludeTax:         r.Tax == 1,
	}
}

type calendarFeedTimestampsRow struct {
	CreatedAt int64 `db:"created_at"`
	UpdatedAt int64 `db:"updated_at"`
}

type CalendarFeedPatch struct {
	CarIDSet           bool
	CarID              *domain.CarID
	IncludeMaintenance *bool
	IncludeInsurance   *bool
	IncludeWarranties  *bool
	IncludeTires       *bool
	IncludeTax         *bool
}

func (p CalendarFeedPatch) applyFilters(base CalendarFeedFilters) CalendarFeedFilters {
	out := base
	if p.IncludeMaintenance != nil {
		out.IncludeMaintenance = *p.IncludeMaintenance
	}
	if p.IncludeInsurance != nil {
		out.IncludeInsurance = *p.IncludeInsurance
	}
	if p.IncludeWarranties != nil {
		out.IncludeWarranties = *p.IncludeWarranties
	}
	if p.IncludeTires != nil {
		out.IncludeTires = *p.IncludeTires
	}
	if p.IncludeTax != nil {
		out.IncludeTax = *p.IncludeTax
	}
	return out
}

func calendarFeedTimestamp(seconds int64) string {
	return time.Unix(seconds, 0).UTC().Format(time.RFC3339)
}

func calendarFeedCarID(value sql.NullInt64) *domain.CarID {
	if !value.Valid {
		return nil
	}
	id := domain.CarID(value.Int64)
	return &id
}

func cloneCalendarFeedCarID(carID *domain.CarID) *domain.CarID {
	if carID == nil {
		return nil
	}
	id := *carID
	return &id
}

func calendarFeedCarArg(carID *domain.CarID) any {
	if carID == nil {
		return nil
	}
	return int64(*carID)
}

func calendarFeedBool(value bool) int {
	if value {
		return 1
	}
	return 0
}

func (s *storeCore) validateCalendarFeedCar(ctx context.Context, db rowQuerier, userID domain.UserID, carID *domain.CarID) error {
	if carID == nil {
		return nil
	}
	if *carID <= 0 {
		return &domain.ValidationError{Field: "carId", Message: "Выберите машину из гаража."}
	}
	var ownerID domain.UserID
	var archivedAt sql.NullString
	err := db.QueryRowContext(ctx, `
		SELECT user_id, archived_at FROM cars WHERE id = ?`, *carID).Scan(&ownerID, &archivedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if ownerID != userID {
		return ErrCarForbidden
	}
	if archivedAt.Valid && archivedAt.String != "" {
		return &domain.ValidationError{Field: "carId", Message: "Машина в архиве. Выберите активную машину."}
	}
	return nil
}

func (s *CalendarRepo) CalendarFeed(ctx context.Context, userID domain.UserID) (CalendarFeedState, error) {
	row, err := scanOne[calendarFeedRow](ctx, s.DB, `
		SELECT car_id, include_maintenance, include_insurance, include_warranties, include_tires, include_tax,
		       created_at, updated_at
		FROM calendar_feeds
		WHERE user_id = ? AND revoked_at IS NULL`, userID)
	if errors.Is(err, ErrNotFound) {
		return CalendarFeedState{Active: false, Filters: defaultCalendarFeedFilters()}, nil
	}
	if err != nil {
		return CalendarFeedState{}, err
	}
	created := calendarFeedTimestamp(row.CreatedAt)
	updated := calendarFeedTimestamp(row.UpdatedAt)
	return CalendarFeedState{
		Active:    true,
		CarID:     row.carID(),
		Filters:   row.filters(),
		CreatedAt: &created,
		UpdatedAt: &updated,
	}, nil
}

func (s *CalendarRepo) UpsertCalendarFeed(ctx context.Context, userID domain.UserID, patch CalendarFeedPatch) (CalendarFeedCreated, error) {
	token, err := newShareToken()
	if err != nil {
		return CalendarFeedCreated{}, err
	}
	digest := sha256.Sum256([]byte(token))

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return CalendarFeedCreated{}, err
	}
	defer tx.Rollback()

	baseFilters := defaultCalendarFeedFilters()
	var effectiveCarID *domain.CarID
	existing, err := scanOne[calendarFeedRow](ctx, tx, `
		SELECT car_id, include_maintenance, include_insurance, include_warranties, include_tires, include_tax
		FROM calendar_feeds
		WHERE user_id = ? AND revoked_at IS NULL`, userID)
	if err == nil {
		effectiveCarID = existing.carID()
		baseFilters = existing.filters()
	} else if !errors.Is(err, ErrNotFound) {
		return CalendarFeedCreated{}, err
	}

	if patch.CarIDSet {
		effectiveCarID = cloneCalendarFeedCarID(patch.CarID)
	}
	filters := patch.applyFilters(baseFilters)

	if err := s.validateCalendarFeedCar(ctx, tx, userID, effectiveCarID); err != nil {
		return CalendarFeedCreated{}, err
	}

	now := time.Now().UTC().Unix()
	timestamps, err := scanOne[calendarFeedTimestampsRow](ctx, tx, `
		INSERT INTO calendar_feeds (
			user_id, car_id, digest,
			include_maintenance, include_insurance, include_warranties, include_tires, include_tax,
			created_at, updated_at, revoked_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
		ON CONFLICT (user_id) DO UPDATE SET
			car_id = excluded.car_id,
			digest = excluded.digest,
			include_maintenance = excluded.include_maintenance,
			include_insurance = excluded.include_insurance,
			include_warranties = excluded.include_warranties,
			include_tires = excluded.include_tires,
			include_tax = excluded.include_tax,
			created_at = excluded.created_at,
			updated_at = excluded.updated_at,
			revoked_at = NULL
		RETURNING created_at, updated_at`,
		userID, calendarFeedCarArg(effectiveCarID), digest[:],
		calendarFeedBool(filters.IncludeMaintenance),
		calendarFeedBool(filters.IncludeInsurance),
		calendarFeedBool(filters.IncludeWarranties),
		calendarFeedBool(filters.IncludeTires),
		calendarFeedBool(filters.IncludeTax),
		now, now)
	if err != nil {
		return CalendarFeedCreated{}, err
	}
	if err := tx.Commit(); err != nil {
		return CalendarFeedCreated{}, err
	}
	created := calendarFeedTimestamp(timestamps.CreatedAt)
	updated := calendarFeedTimestamp(timestamps.UpdatedAt)
	return CalendarFeedCreated{
		Token: token,
		State: CalendarFeedState{
			Active:    true,
			CarID:     cloneCalendarFeedCarID(effectiveCarID),
			Filters:   filters,
			CreatedAt: &created,
			UpdatedAt: &updated,
		},
	}, nil
}

func (s *CalendarRepo) UpdateCalendarFeedFilters(ctx context.Context, userID domain.UserID, patch CalendarFeedPatch) (CalendarFeedState, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return CalendarFeedState{}, err
	}
	defer tx.Rollback()

	existing, err := scanOne[calendarFeedRow](ctx, tx, `
		SELECT car_id, include_maintenance, include_insurance, include_warranties, include_tires, include_tax
		FROM calendar_feeds
		WHERE user_id = ? AND revoked_at IS NULL`, userID)
	if errors.Is(err, ErrNotFound) {
		return CalendarFeedState{}, ErrNotFound
	}
	if err != nil {
		return CalendarFeedState{}, err
	}

	effectiveCarID := existing.carID()
	if patch.CarIDSet {
		effectiveCarID = cloneCalendarFeedCarID(patch.CarID)
	}
	if err := s.validateCalendarFeedCar(ctx, tx, userID, effectiveCarID); err != nil {
		return CalendarFeedState{}, err
	}

	filters := patch.applyFilters(existing.filters())

	now := time.Now().UTC().Unix()
	timestamps, err := scanOne[calendarFeedTimestampsRow](ctx, tx, `
		UPDATE calendar_feeds SET
			car_id = ?,
			include_maintenance = ?,
			include_insurance = ?,
			include_warranties = ?,
			include_tires = ?,
			include_tax = ?,
			updated_at = ?
		WHERE user_id = ? AND revoked_at IS NULL
		RETURNING created_at, updated_at`,
		calendarFeedCarArg(effectiveCarID),
		calendarFeedBool(filters.IncludeMaintenance),
		calendarFeedBool(filters.IncludeInsurance),
		calendarFeedBool(filters.IncludeWarranties),
		calendarFeedBool(filters.IncludeTires),
		calendarFeedBool(filters.IncludeTax),
		now, userID)
	if errors.Is(err, ErrNotFound) {
		return CalendarFeedState{}, ErrNotFound
	}
	if err != nil {
		return CalendarFeedState{}, err
	}
	if err := tx.Commit(); err != nil {
		return CalendarFeedState{}, err
	}
	created := calendarFeedTimestamp(timestamps.CreatedAt)
	updated := calendarFeedTimestamp(timestamps.UpdatedAt)
	return CalendarFeedState{
		Active:    true,
		CarID:     cloneCalendarFeedCarID(effectiveCarID),
		Filters:   filters,
		CreatedAt: &created,
		UpdatedAt: &updated,
	}, nil
}

func (s *CalendarRepo) RevokeCalendarFeed(ctx context.Context, userID domain.UserID) error {
	nowUnix := time.Now().Unix()
	_, err := s.DB.ExecContext(ctx, `
		UPDATE calendar_feeds
		SET revoked_at = ?, updated_at = ?
		WHERE user_id = ? AND revoked_at IS NULL`, nowUnix, nowUnix, userID)
	return err
}
