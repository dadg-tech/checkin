package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

var ErrOnboardingClosed = errors.New("onboarding closed")

func (s *GarageRepo) SetInterfaceTourVersion(ctx context.Context, userID domain.UserID, version string) error {
	if err := (domain.InterfaceTourInput{Version: version}).Validate(); err != nil {
		return err
	}
	result, err := s.DB.ExecContext(ctx, `
		UPDATE users SET interface_tour_version = ?, updated_at = ?
		WHERE id = ? AND telegram_id IS NOT NULL`,
		strings.TrimSpace(version), domain.Timestamp(), userID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func (s *CarRepo) FinishOnboarding(ctx context.Context, input domain.OnboardingInput, today, latestDate string) error {
	if err := input.Normalize(); err != nil {
		return err
	}
	// New optional fields must be omitted from the hash for retries from older clients.
	body, err := json.Marshal(input)
	if err != nil {
		return err
	}
	fingerprint := fmt.Sprintf("%x", sha256.Sum256(body))
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	id := s.scope.CarID
	var currentKm int64
	err = tx.QueryRowContext(ctx, `
		UPDATE cars SET onboarding_state = ?
		WHERE id = ? AND user_id = ? AND archived_at IS NULL AND onboarding_state = 'pending'
		RETURNING odometer_km`, fingerprint, id, s.scope.UserID).Scan(&currentKm)
	if errors.Is(err, sql.ErrNoRows) {
		var replay bool
		err = tx.QueryRowContext(ctx, "SELECT onboarding_state IS NOT DISTINCT FROM ? FROM cars WHERE id = ? AND user_id = ?", fingerprint, id, s.scope.UserID).Scan(&replay)
		if err != nil {
			return err
		}
		if !replay {
			return ErrOnboardingClosed
		}
		return nil
	}
	if err != nil {
		return err
	}
	if err = input.Validate(currentKm, latestDate); err != nil {
		return err
	}
	occurredAt := time.Now().UTC().Format(time.RFC3339)
	if domain.LedgerCurrency(input.Currency) != "RUB" {
		if err = chooseLedgerCurrency(ctx, tx, id, input.Currency); err != nil {
			return err
		}
	}
	if input.Skip {
		if err = recordOnboardingEventTx(ctx, tx, s.scope.UserID, domain.OnboardingStepCarProfile, domain.OnboardingOutcomeSkipped, "", occurredAt); err != nil {
			return err
		}
		return tx.Commit()
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE cars SET name = ?, spec = COALESCE(?, spec), vin = COALESCE(?, vin),
		                plate = COALESCE(?, plate), updated_at = ?
		WHERE id = ?`, input.Name, input.Spec, input.VIN, input.Plate, domain.Timestamp(), id); err != nil {
		return err
	}
	if err = syncCover(ctx, tx, s.covers, id, explicitCover(input.CoverCatalogID)); err != nil {
		return err
	}
	if km := input.OdometerKm; km != nil && *km != currentKm {
		if _, _, err = insertManualReading(ctx, tx, id, *km, today, ""); err != nil {
			return err
		}
	}
	var itemID *int64
	if input.Calendar != nil {
		item, err := input.Maintenance()
		if err != nil {
			return err
		}
		if err = insertMaintenance(ctx, tx, id, &item); err != nil {
			return err
		}
		itemID = &item.ID
	}
	if last := input.LastService; last != nil {
		log := domain.ServiceLog{
			Kind: domain.LogService, Title: domain.ScheduledService,
			DoneDate: last.Date, OdometerKm: last.OdometerKm, MaintenanceItemID: itemID,
		}
		if _, err = maintenance.AppendLog(ctx, workTx{&MaintenanceRepo{s.carCore}, tx, "", "onboarding"}, log, nil, domain.Service, nil); err != nil {
			return err
		}
	}
	if err = recordOnboardingEventTx(ctx, tx, s.scope.UserID, domain.OnboardingStepCarProfile, domain.OnboardingOutcomeCompleted, "", occurredAt); err != nil {
		return err
	}
	return tx.Commit()
}
