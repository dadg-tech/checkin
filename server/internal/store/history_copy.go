package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"checkin/server/internal/domain"
)

func requireTechnicalHistory(ctx context.Context, tx *sql.Tx, pg bool, id domain.CarID) error {
	var present bool
	err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM service_logs sl WHERE sl.car_id = c.id AND `+technicalServiceLog(pg)+`)
		    OR EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = c.id AND kind = 'service')
		    OR EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = c.id)
		    OR EXISTS (SELECT 1 FROM tire_changeovers WHERE car_id = c.id)
		    OR EXISTS (SELECT 1 FROM tire_sets WHERE car_id = c.id
		               AND (model <> '' OR size <> '' OR purchase_date IS NOT NULL))
		FROM cars c WHERE c.id = ?1 AND c.archived_at IS NULL`, id).Scan(&present)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err == nil && !present {
		return ErrHistoryEmpty
	}
	return err
}

// A first login can reserve the only slot before the buyer opens the link.
// Reuse only a pristine placeholder: bots and family editors can add records
// before onboarding. Never discard another car or inherit a published link.
func (src historyVehicle) destination(ctx context.Context, tx *sql.Tx, buyer domain.User) (domain.CarOption, error) {
	car := domain.CarOption{Name: src.name, AccessRole: domain.RoleOwner, OwnerUserID: buyer.ID, WritesAllowed: true}
	now := domain.Timestamp()
	if !buyer.AllowsCarCount(buyer.ActiveCarCount) {
		return car, ErrCarLimit
	}
	if buyer.ActiveCarCount > 0 {
		err := tx.QueryRowContext(ctx, `
			UPDATE cars SET name = ?, spec = ?, updated_at = ?, onboarding_state = NULL
			WHERE id = (
				SELECT c.id FROM cars c WHERE c.user_id = ? AND c.archived_at IS NULL
				AND c.onboarding_state = 'pending' AND c.name = ? AND c.created_at = c.updated_at
				AND c.spec = '' AND c.vin = '' AND c.plate = '' AND c.odometer_km = 0 AND c.photo_path IS NULL
				AND NOT EXISTS (SELECT 1 FROM tire_sets WHERE car_id = c.id
				    AND (model <> '' OR size <> '' OR purchase_date IS NOT NULL OR storage_location <> ''))
				AND NOT EXISTS (SELECT 1 FROM tire_changeovers WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM expenses WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM trips WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM agreed_estimates WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM workshop_handoffs WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM service_logs WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_issues WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_passport_items WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM expense_templates WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM inspections WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM inspection_templates WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM symptoms WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM scheduled_reminders WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_members WHERE car_id = c.id AND revoked_at IS NULL)
				AND NOT EXISTS (SELECT 1 FROM garage_member_invites WHERE car_id = c.id
				    AND redeemed_at IS NULL AND revoked_at IS NULL)
				AND NOT EXISTS (SELECT 1 FROM automation_tokens WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_market_watches WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM supplies WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM bank_imports WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM missed_fuel_reminders WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM pilot_requests WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM telegram_intake_batches WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM telegram_chat_state WHERE active_car_id = c.id AND mode <> 'idle')
				AND NOT EXISTS (SELECT 1 FROM bmw_club_consent WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM retrofit_projects WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_valuations WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_financing WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_family_budgets WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM part_candidates WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM dossier_shares WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM annual_wrapped_snapshots WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM history_transfers WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM car_transfer_offers WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM sto_shares WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM fuel_checkout_orders WHERE car_id = c.id)
				AND NOT EXISTS (SELECT 1 FROM user_webhooks WHERE car_id = c.id)
				LIMIT 1
			) RETURNING id`, src.name, src.spec, now, buyer.ID, defaultCarName).Scan(&car.ID)
		if !errors.Is(err, sql.ErrNoRows) {
			return car, err
		}
		if !buyer.AllowsCarCount(buyer.ActiveCarCount + 1) {
			return car, ErrCarLimit
		}
	}
	err := tx.QueryRowContext(ctx, `
		INSERT INTO cars (user_id, name, spec, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?) RETURNING id`, buyer.ID, src.name, src.spec, now, now).Scan(&car.ID)
	return car, err
}

// Each insert lists the fields the buyer may receive. In particular, omit
// comments, prices, authors, file references, request keys and replay bodies.
// Keep the original creation timestamps for future chronology checks.
func (src historyVehicle) copyTo(ctx context.Context, tx *sql.Tx, pg bool, buyer domain.User) (domain.CarOption, error) {
	car, err := src.destination(ctx, tx, buyer)
	if err != nil {
		return car, err
	}
	items, err := src.copyMaintenance(ctx, tx, car.ID)
	if err != nil {
		return car, err
	}
	logs, err := src.copyLogs(ctx, tx, pg, car.ID, items)
	if err != nil {
		return car, err
	}
	if err = src.copyParts(ctx, tx, car.ID, logs); err != nil {
		return car, err
	}
	if err = src.copyReadings(ctx, tx, car.ID, logs); err != nil {
		return car, err
	}
	return car, src.copyTires(ctx, tx, car.ID)
}

func (src historyVehicle) copyMaintenance(ctx context.Context, tx *sql.Tx, dest domain.CarID) (map[int64]int64, error) {
	type sourceRow struct {
		id    int64
		title string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.id, &row.title)
		return row, err
	}, `
		SELECT id, title FROM maintenance_items WHERE car_id = ? AND kind = 'service' ORDER BY id`, src.id)
	if err != nil {
		return nil, err
	}
	ids := make(map[int64]int64)
	for _, row := range rows {
		id, title := row.id, row.title
		var newID int64
		err := tx.QueryRowContext(ctx, `
			INSERT INTO maintenance_items (car_id, kind, title, interval_months, interval_km,
				last_done_date, last_done_odometer_km, due_date, due_odometer_km,
				remind_days_before, remind_km_before, service_zones, created_at, updated_at)
			SELECT ?, kind, ?, interval_months, interval_km, last_done_date, last_done_odometer_km,
				due_date, due_odometer_km, remind_days_before, remind_km_before, service_zones, created_at, updated_at
			FROM maintenance_items WHERE car_id = ? AND id = ? RETURNING id`,
			dest, src.redact(title), src.id, id).Scan(&newID)
		if err != nil {
			return nil, err
		}
		ids[id] = newID
	}
	return ids, nil
}

func (src historyVehicle) copyLogs(ctx context.Context, tx *sql.Tx, pg bool, dest domain.CarID, items map[int64]int64) (map[int64]int64, error) {
	type sourceRow struct {
		id, item int64
		title    string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.id, &row.title, &row.item)
		return row, err
	}, `
		SELECT sl.id, sl.title, COALESCE(sl.maintenance_item_id, 0) FROM service_logs sl
		WHERE sl.car_id = ?1 AND `+technicalServiceLog(pg)+` ORDER BY sl.id`, src.id)
	if err != nil {
		return nil, err
	}
	ids := make(map[int64]int64)
	ctx = withImportWebhooks(ctx)
	for _, row := range rows {
		id, title, item := row.id, row.title, row.item
		var newID int64
		err := tx.QueryRowContext(ctx, `
			INSERT INTO service_logs (car_id, kind, title, done_date, odometer_km,
				maintenance_item_id, service_zones, created_at, updated_at)
			SELECT ?, kind, ?, done_date, odometer_km, NULLIF(?, 0), service_zones, created_at, updated_at
			FROM service_logs WHERE car_id = ? AND id = ? RETURNING id`,
			dest, src.redact(title), items[item], src.id, id).Scan(&newID)
		if err != nil {
			return nil, err
		}
		if err := enqueueRecordWebhook(ctx, tx, dest, domain.WebhookEventServiceCompleted, newID); err != nil {
			return nil, err
		}
		ids[id] = newID
	}
	return ids, nil
}

func (src historyVehicle) copyParts(ctx context.Context, tx *sql.Tx, dest domain.CarID, logs map[int64]int64) error {
	type sourceRow struct {
		log                                       int64
		zone, name, sku, manufacturer, side, axle string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.log, &row.zone, &row.name, &row.sku, &row.manufacturer, &row.side, &row.axle)
		return row, err
	}, `
		SELECT service_log_id, zone, name, sku, manufacturer, side, axle FROM installed_parts WHERE car_id = ? ORDER BY id`, src.id)
	if err != nil {
		return err
	}
	for _, row := range rows {
		log, zone, name, sku, manufacturer, side, axle := row.log, row.zone, row.name, row.sku, row.manufacturer, row.side, row.axle
		if logs[log] == 0 {
			continue
		}
		// Distinct part names can coincide once a price or plate is masked.
		// Number duplicates within the same work and zone, keeping both SKUs.
		id, base, sku := newRecordUUID(), src.redact(name), src.redact(sku)
		name, manufacturer = base, src.redact(manufacturer)
		for n := 2; ; n++ {
			result, err := tx.ExecContext(ctx, `
				INSERT INTO installed_parts (car_id, id, service_log_id, zone, name, name_key, sku, manufacturer, side, axle)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (car_id, service_log_id, zone, name_key) DO NOTHING`,
				dest, id, logs[log], zone, name, partPositionKey(name, side, axle), sku, manufacturer, side, axle)
			if err != nil {
				return err
			}
			count, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if count != 0 {
				break
			}
			suffix := fmt.Sprintf(" (%d)", n)
			name = fmt.Sprintf("%.*s%s", 120-len(suffix), base, suffix)
		}
	}
	return nil
}

func (src historyVehicle) copyReadings(ctx context.Context, tx *sql.Tx, dest domain.CarID, logs map[int64]int64) error {
	// A paid service stores its reading on the linked expense. Move such
	// readings to the copied work and detach all other expense information.
	type sourceRow struct {
		km, log       int64
		date, created string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.km, &row.date, &row.created, &row.log)
		return row, err
	}, `
		SELECT r.odometer_km, r.recorded_date, r.created_at, COALESCE(r.service_log_id, sl.id, 0)
		FROM odometer_readings r
		LEFT JOIN service_logs sl ON sl.car_id = r.car_id AND sl.expense_id = r.expense_id
			AND NOT EXISTS (SELECT 1 FROM odometer_readings direct
				WHERE direct.car_id = sl.car_id AND direct.service_log_id = sl.id)
		WHERE r.car_id = ? ORDER BY r.id`, src.id)
	if err != nil {
		return err
	}
	for _, row := range rows {
		km, date, created, log := row.km, row.date, row.created, row.log
		source := "manual"
		if logs[log] != 0 {
			source = "service"
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, created_at, source, service_log_id)
			VALUES (?, ?, ?, ?, ?, NULLIF(?, 0))`, dest, km, date, created, source, logs[log]); err != nil {
			return err
		}
	}
	return reconcileOdometer(ctx, tx, dest)
}

func (src historyVehicle) copyTires(ctx context.Context, tx *sql.Tx, dest domain.CarID) error {
	type sourceRow struct {
		season, model, size string
		date                *string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.season, &row.model, &row.size, &row.date)
		return row, err
	}, `
		SELECT season, model, size, purchase_date FROM tire_sets WHERE car_id = ?`, src.id)
	if err != nil {
		return err
	}
	for _, row := range rows {
		season, model, size, date := row.season, row.model, row.size, row.date
		if _, err := tx.ExecContext(ctx, `
			UPDATE tire_sets SET model = ?, size = ?, purchase_date = ?
			WHERE car_id = ? AND season = ?`, src.redact(model), src.redact(size), date, dest, season); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO tire_changeovers (car_id, season, date, odometer_km)
		SELECT ?, season, date, odometer_km FROM tire_changeovers WHERE car_id = ?`, dest, src.id)
	return err
}
