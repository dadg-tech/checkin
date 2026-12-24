package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/calendar"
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
	var state CalendarFeedState
	var carID sql.NullInt64
	var maintenance, insurance, warranties, tires, tax int
	var createdAt, updatedAt int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT car_id, include_maintenance, include_insurance, include_warranties, include_tires, include_tax,
		       created_at, updated_at
		FROM calendar_feeds
		WHERE user_id = ? AND revoked_at IS NULL`, userID).
		Scan(&carID, &maintenance, &insurance, &warranties, &tires, &tax, &createdAt, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return CalendarFeedState{Active: false, Filters: defaultCalendarFeedFilters()}, nil
	}
	if err != nil {
		return CalendarFeedState{}, err
	}
	created := calendarFeedTimestamp(createdAt)
	updated := calendarFeedTimestamp(updatedAt)
	state = CalendarFeedState{
		Active: true,
		CarID:  calendarFeedCarID(carID),
		Filters: CalendarFeedFilters{
			IncludeMaintenance: maintenance == 1,
			IncludeInsurance:   insurance == 1,
			IncludeWarranties:  warranties == 1,
			IncludeTires:       tires == 1,
			IncludeTax:         tax == 1,
		},
		CreatedAt: &created,
		UpdatedAt: &updated,
	}
	return state, nil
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

	var existingCarID sql.NullInt64
	var maintenance, insurance, warranties, tires, tax int
	baseFilters := defaultCalendarFeedFilters()
	var effectiveCarID *domain.CarID
	err = tx.QueryRowContext(ctx, `
		SELECT car_id, include_maintenance, include_insurance, include_warranties, include_tires, include_tax
		FROM calendar_feeds
		WHERE user_id = ? AND revoked_at IS NULL`, userID).
		Scan(&existingCarID, &maintenance, &insurance, &warranties, &tires, &tax)
	if err == nil {
		effectiveCarID = calendarFeedCarID(existingCarID)
		baseFilters = CalendarFeedFilters{
			IncludeMaintenance: maintenance == 1,
			IncludeInsurance:   insurance == 1,
			IncludeWarranties:  warranties == 1,
			IncludeTires:       tires == 1,
			IncludeTax:         tax == 1,
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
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
	var createdAt, updatedAt int64
	err = tx.QueryRowContext(ctx, `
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
		now, now).Scan(&createdAt, &updatedAt)
	if err != nil {
		return CalendarFeedCreated{}, err
	}
	if err := tx.Commit(); err != nil {
		return CalendarFeedCreated{}, err
	}
	created := calendarFeedTimestamp(createdAt)
	updated := calendarFeedTimestamp(updatedAt)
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

	var existingCarID sql.NullInt64
	var maintenance, insurance, warranties, tires, tax int
	err = tx.QueryRowContext(ctx, `
		SELECT car_id, include_maintenance, include_insurance, include_warranties, include_tires, include_tax
		FROM calendar_feeds
		WHERE user_id = ? AND revoked_at IS NULL`, userID).
		Scan(&existingCarID, &maintenance, &insurance, &warranties, &tires, &tax)
	if errors.Is(err, sql.ErrNoRows) {
		return CalendarFeedState{}, ErrNotFound
	}
	if err != nil {
		return CalendarFeedState{}, err
	}

	effectiveCarID := calendarFeedCarID(existingCarID)
	if patch.CarIDSet {
		effectiveCarID = cloneCalendarFeedCarID(patch.CarID)
	}
	if err := s.validateCalendarFeedCar(ctx, tx, userID, effectiveCarID); err != nil {
		return CalendarFeedState{}, err
	}

	filters := patch.applyFilters(CalendarFeedFilters{
		IncludeMaintenance: maintenance == 1,
		IncludeInsurance:   insurance == 1,
		IncludeWarranties:  warranties == 1,
		IncludeTires:       tires == 1,
		IncludeTax:         tax == 1,
	})

	now := time.Now().UTC().Unix()
	var createdAt, updatedAt int64
	err = tx.QueryRowContext(ctx, `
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
		now, userID).Scan(&createdAt, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return CalendarFeedState{}, ErrNotFound
	}
	if err != nil {
		return CalendarFeedState{}, err
	}
	if err := tx.Commit(); err != nil {
		return CalendarFeedState{}, err
	}
	created := calendarFeedTimestamp(createdAt)
	updated := calendarFeedTimestamp(updatedAt)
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

func parseCalendarTimestamp(value string) (time.Time, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05",
		time.DateOnly,
	} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC(), true
		}
	}
	return time.Time{}, false
}

func calendarEventLastModified(updatedAt, createdAt string, fallback time.Time) time.Time {
	if parsed, ok := parseCalendarTimestamp(updatedAt); ok {
		return parsed
	}
	if parsed, ok := parseCalendarTimestamp(createdAt); ok {
		return parsed
	}
	return fallback
}

var defaultCalendarAlertDays = []int{7, 1}

func calendarEventRemindDays(extra ...int) []int {
	days := make([]int, 0, len(extra)+len(defaultCalendarAlertDays))
	for _, day := range extra {
		if day > 0 && !slices.Contains(defaultCalendarAlertDays, day) && !slices.Contains(days, day) {
			days = append(days, day)
		}
	}
	return append(days, defaultCalendarAlertDays...)
}

type calendarCar struct {
	ID    domain.CarID
	Name  string
	VIN   string
	Plate string
}

type calendarMaintenanceRow struct {
	ID         int64
	Title      string
	DueDate    string
	RemindDays int
	UpdatedAt  string
	CreatedAt  string
}

type calendarReminderRow struct {
	ID        int64
	Title     string
	RemindOn  string
	CreatedAt string
}

type calendarInsuranceRow struct {
	ID        int64
	Kind      string
	EndDate   string
	UpdatedAt string
	CreatedAt string
}

type calendarWarrantyRow struct {
	ID        string
	Title     string
	StartDate string
	Months    int
	UpdatedAt string
}

type calendarTireChangeover struct {
	Season string
	Date   string
}

// CalendarFeedByToken resolves a public subscription token and projects only
// privacy-safe calendar events for the account's active cars.
func (s *CalendarRepo) CalendarFeedByToken(ctx context.Context, rawToken string, now time.Time) (calendar.Feed, error) {
	return s.CalendarFeedByTokenLanguage(ctx, rawToken, now, "ru")
}

func (s *CalendarRepo) CalendarFeedByTokenLanguage(ctx context.Context, rawToken string, now time.Time, language string) (calendar.Feed, error) {
	labelFor := func(ru, en string) string {
		if language == "en" {
			return en
		}
		return ru
	}

	digest := sha256.Sum256([]byte(rawToken))
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return calendar.Feed{}, err
	}
	defer tx.Rollback()

	var userID domain.UserID
	var carID sql.NullInt64
	var maintenance, insurance, warranties, tires, tax int
	var feedUpdatedAt int64
	err = tx.QueryRowContext(ctx, `
		SELECT user_id, car_id, include_maintenance, include_insurance, include_warranties,
		       include_tires, include_tax, updated_at
		FROM calendar_feeds
		WHERE digest = ? AND revoked_at IS NULL`, digest[:]).
		Scan(&userID, &carID, &maintenance, &insurance, &warranties, &tires, &tax, &feedUpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return calendar.Feed{}, ErrNotFound
	}
	if err != nil {
		return calendar.Feed{}, err
	}
	filters := CalendarFeedFilters{
		IncludeMaintenance: maintenance == 1,
		IncludeInsurance:   insurance == 1,
		IncludeWarranties:  warranties == 1,
		IncludeTires:       tires == 1,
		IncludeTax:         tax == 1,
	}
	feedTime := time.Unix(feedUpdatedAt, 0).UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	now = now.UTC()

	carQuery := `SELECT id, name, vin, plate FROM cars WHERE user_id = ? AND archived_at IS NULL`
	carArgs := []any{userID}
	if carID.Valid {
		carQuery += ` AND id = ?`
		carArgs = append(carArgs, carID.Int64)
	}
	carQuery += ` ORDER BY id`
	cars, err := queryItems(ctx, tx, func(row scanner) (calendarCar, error) {
		var car calendarCar
		err := row.Scan(&car.ID, &car.Name, &car.VIN, &car.Plate)
		return car, err
	}, carQuery, carArgs...)
	if err != nil {
		return calendar.Feed{}, err
	}

	events := make([]calendar.Event, 0)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	cutoff := today.AddDate(0, 0, -30)

	for _, car := range cars {
		redact := redactCarIdentifiers(car.VIN, car.Plate)
		carName := strings.TrimSpace(redact(car.Name))
		if carName == "" || (language == "en" && carName == defaultCarName) {
			carName = labelFor("Автомобиль", "Car")
		}
		if filters.IncludeMaintenance {
			items, err := queryItems(ctx, tx, scanCalendarMaintenance, `
				SELECT id, title, due_date, remind_days_before, updated_at, created_at
				FROM maintenance_items
				WHERE car_id = ? AND kind = 'service' AND due_date IS NOT NULL AND due_date <> ''
				ORDER BY id`, car.ID)
			if err != nil {
				return calendar.Feed{}, err
			}
			for _, item := range items {
				due, err := time.Parse(time.DateOnly, item.DueDate)
				if err != nil {
					continue
				}
				events = append(events, calendar.Event{
					UID:          fmt.Sprintf("maint-%d@checkin", item.ID),
					Date:         due,
					Summary:      fmt.Sprintf(labelFor("ТО: %s · %s", "Service: %s · %s"), redact(item.Title), carName),
					LastModified: calendarEventLastModified(item.UpdatedAt, item.CreatedAt, feedTime),
					RemindDays:   calendarEventRemindDays(item.RemindDays),
				})
			}

			reminders, err := queryItems(ctx, tx, func(row scanner) (calendarReminderRow, error) {
				var reminder calendarReminderRow
				err := row.Scan(&reminder.ID, &reminder.Title, &reminder.RemindOn, &reminder.CreatedAt)
				return reminder, err
			}, `
				SELECT id, title, remind_on, created_at
				FROM scheduled_reminders
				WHERE car_id = ? AND sent_at IS NULL
				ORDER BY id`, car.ID)
			if err != nil {
				return calendar.Feed{}, err
			}
			for _, reminder := range reminders {
				due, err := time.Parse(time.DateOnly, reminder.RemindOn)
				if err != nil {
					continue
				}
				events = append(events, calendar.Event{
					UID:          fmt.Sprintf("rem-%d@checkin", reminder.ID),
					Date:         due,
					Summary:      fmt.Sprintf(labelFor("Напоминание: %s · %s", "Reminder: %s · %s"), redact(reminder.Title), carName),
					LastModified: calendarEventLastModified("", reminder.CreatedAt, feedTime),
					RemindDays:   calendarEventRemindDays(),
				})
			}
		}

		if filters.IncludeInsurance {
			documents, err := queryItems(ctx, tx, scanCalendarMaintenance, `
				SELECT id, title, due_date, remind_days_before, updated_at, created_at
				FROM maintenance_items
				WHERE car_id = ? AND kind = 'document' AND due_date IS NOT NULL AND due_date <> ''
				ORDER BY id`, car.ID)
			if err != nil {
				return calendar.Feed{}, err
			}
			for _, item := range documents {
				due, err := time.Parse(time.DateOnly, item.DueDate)
				if err != nil {
					continue
				}
				events = append(events, calendar.Event{
					UID:          fmt.Sprintf("maint-%d@checkin", item.ID),
					Date:         due,
					Summary:      fmt.Sprintf(labelFor("Документ: %s · %s", "Document: %s · %s"), redact(item.Title), carName),
					LastModified: calendarEventLastModified(item.UpdatedAt, item.CreatedAt, feedTime),
					RemindDays:   calendarEventRemindDays(item.RemindDays),
				})
			}

			policies, err := queryItems(ctx, tx, func(row scanner) (calendarInsuranceRow, error) {
				var policy calendarInsuranceRow
				err := row.Scan(&policy.ID, &policy.Kind, &policy.EndDate, &policy.UpdatedAt, &policy.CreatedAt)
				return policy, err
			}, `
				SELECT id, kind, end_date, updated_at, created_at
				FROM insurance_policies
				WHERE car_id = ? AND end_date IS NOT NULL AND end_date <> ''
				ORDER BY id`, car.ID)
			if err != nil {
				return calendar.Feed{}, err
			}
			for _, policy := range policies {
				due, err := time.Parse(time.DateOnly, policy.EndDate)
				if err != nil {
					continue
				}
				label := labelFor("Страховка", "Insurance")
				switch policy.Kind {
				case "osago":
					label = labelFor("ОСАГО", "OSAGO")
				case "kasko":
					label = labelFor("КАСКО", "CASCO")
				}
				events = append(events, calendar.Event{
					UID:          fmt.Sprintf("ins-%d@checkin", policy.ID),
					Date:         due,
					Summary:      fmt.Sprintf(labelFor("%s: Окончание полиса · %s", "%s: policy expires · %s"), label, carName),
					LastModified: calendarEventLastModified(policy.UpdatedAt, policy.CreatedAt, feedTime),
					RemindDays:   calendarEventRemindDays(),
				})
			}
		}

		if filters.IncludeWarranties {
			warrantyItems, err := queryItems(ctx, tx, func(row scanner) (calendarWarrantyRow, error) {
				var warranty calendarWarrantyRow
				err := row.Scan(&warranty.ID, &warranty.Title, &warranty.StartDate, &warranty.Months, &warranty.UpdatedAt)
				return warranty, err
			}, `
				SELECT w.id, w.title, w.start_date, w.months,
				       COALESCE(e.updated_at, e.created_at, sl.created_at, '')
				FROM warranties w
				LEFT JOIN expenses e ON e.car_id = w.car_id AND e.id = w.expense_id
				LEFT JOIN service_logs sl ON sl.car_id = w.car_id AND sl.id = w.service_log_id
				WHERE w.car_id = ?
				ORDER BY w.start_date, w.id`, car.ID)
			if err != nil {
				return calendar.Feed{}, err
			}
			for _, warranty := range warrantyItems {
				endDate := domain.AddCalendarMonths(warranty.StartDate, int64(warranty.Months))
				due, err := time.Parse(time.DateOnly, endDate)
				if err != nil {
					continue
				}
				events = append(events, calendar.Event{
					UID:          fmt.Sprintf("war-%d-%s@checkin", car.ID, warranty.ID),
					Date:         due,
					Summary:      fmt.Sprintf(labelFor("Гарантия: %s · %s", "Warranty: %s · %s"), redact(warranty.Title), carName),
					LastModified: calendarEventLastModified(warranty.UpdatedAt, "", feedTime),
					RemindDays:   calendarEventRemindDays(),
				})
			}
		}

		if filters.IncludeTax {
			for year := now.Year(); year <= now.Year()+1; year++ {
				date := time.Date(year, time.December, 1, 0, 0, 0, 0, time.UTC)
				if date.Before(cutoff) {
					continue
				}
				events = append(events, calendar.Event{
					UID:          fmt.Sprintf("tax-%d-%d@checkin", car.ID, year),
					Date:         date,
					Summary:      fmt.Sprintf(labelFor("Транспортный налог за %d год · %s", "Vehicle tax for %d · %s"), year-1, carName),
					Description:  labelFor("Срок уплаты транспортного налога — 1 декабря (если выпадает на выходной, переносится на ближайший рабочий день).", "Vehicle tax is due on December 1 or the following business day if that falls on a weekend."),
					LastModified: feedTime,
					RemindDays:   calendarEventRemindDays(),
				})
			}
		}

		if filters.IncludeTires {
			changes, err := queryItems(ctx, tx, func(row scanner) (calendarTireChangeover, error) {
				var change calendarTireChangeover
				err := row.Scan(&change.Season, &change.Date)
				return change, err
			}, `
				SELECT season, date FROM tire_changeovers
				WHERE car_id = ?
				ORDER BY date, id`, car.ID)
			if err != nil {
				return calendar.Feed{}, err
			}
			var hasSets bool
			if err := tx.QueryRowContext(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM tire_sets
					WHERE car_id = ? AND (
						trim(model) <> '' OR trim(size) <> '' OR
						(purchase_date IS NOT NULL AND trim(purchase_date) <> '') OR
						trim(storage_location) <> '' OR
						purchase_expense_id IS NOT NULL OR
						lifespan_km IS NOT NULL
					)
				)`, car.ID).Scan(&hasSets); err != nil {
				return calendar.Feed{}, err
			}
			if !hasSets && len(changes) == 0 {
				continue
			}
			done := make(map[string]bool, len(changes))
			for _, change := range changes {
				if len(change.Date) >= 4 {
					done[fmt.Sprintf("%s-%s", change.Season, change.Date[:4])] = true
				}
			}
			seasons := []struct {
				season  string
				month   time.Month
				day     int
				summary string
			}{
				{"summer", time.April, 15, labelFor("Переобувка на летнюю резину", "Switch to summer tires")},
				{"winter", time.October, 15, labelFor("Переобувка на зимнюю резину", "Switch to winter tires")},
			}
			for year := now.Year(); year <= now.Year()+1; year++ {
				for _, season := range seasons {
					if done[fmt.Sprintf("%s-%d", season.season, year)] {
						continue
					}
					date := time.Date(year, season.month, season.day, 0, 0, 0, 0, time.UTC)
					if date.Before(cutoff) {
						continue
					}
					events = append(events, calendar.Event{
						UID:          fmt.Sprintf("tire-%d-%s-%d@checkin", car.ID, season.season, year),
						Date:         date,
						Summary:      fmt.Sprintf("%s · %s", season.summary, carName),
						LastModified: feedTime,
						RemindDays:   calendarEventRemindDays(),
					})
				}
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return calendar.Feed{}, err
	}
	return calendar.Feed{Name: labelFor(defaultCalendarFeedName, "Check-in garage"), Events: events}, nil
}

func scanCalendarMaintenance(row scanner) (calendarMaintenanceRow, error) {
	var item calendarMaintenanceRow
	err := row.Scan(&item.ID, &item.Title, &item.DueDate, &item.RemindDays, &item.UpdatedAt, &item.CreatedAt)
	return item, err
}
