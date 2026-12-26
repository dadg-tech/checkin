package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

type BillingRights struct {
	ValidUntil time.Time
	Premium    bool
	MaxCars    int
	Analytics  bool
}

func (r BillingRights) PremiumUntil() *time.Time {
	if r.Premium && time.Now().Before(r.ValidUntil) {
		return &r.ValidUntil
	}
	return nil
}

type BillingLink struct {
	ID         string
	Generation int64
	BillingRights
}

// ConfigureDADGPay sets the issuer before starting request handlers or workers.
func (s *storeCore) ConfigureDADGPay(issuer string, renew func(context.Context, domain.UserID)) {
	s.renewBilling = renew
	s.billingIssuer = issuer
}

func (s *AccountRepo) DADGPayLink(ctx context.Context, userID domain.UserID, issuer string) (BillingLink, error) {
	return queryBillingLink(ctx, s.DB, userID, issuer)
}

func queryBillingLink(ctx context.Context, db rowQuerier, userID domain.UserID, issuer string) (BillingLink, error) {
	var link BillingLink
	var until int64
	err := db.QueryRowContext(ctx, `
		SELECT link_id, link_generation, pay_valid_until, pay_premium, pay_max_cars, pay_analytics
		FROM dadg_identities WHERE user_id = ? AND issuer = ? AND link_id <> '' AND link_generation > 0`,
		userID, issuer).Scan(&link.ID, &link.Generation, &until, &link.Premium, &link.MaxCars, &link.Analytics)
	if errors.Is(err, sql.ErrNoRows) {
		return BillingLink{}, nil
	}
	if until > 0 {
		link.ValidUntil = time.Unix(0, until).UTC()
	}
	return link, err
}

// A nil revision is an authoritative denial. It retains the revision floor
// and stops requests begun before the denial from restoring access.
func (s *AccountRepo) SaveDADGPaySnapshot(ctx context.Context, userID domain.UserID, issuer string, link BillingLink, observedAt time.Time, rights BillingRights, revision *int64) error {
	observed := observedAt.UnixNano()
	if revision == nil {
		_, err := s.DB.ExecContext(ctx, `
			UPDATE dadg_identities SET pay_valid_until = 0, pay_premium = FALSE, pay_max_cars = 0,
				pay_analytics = FALSE, pay_observed_at = ?
			WHERE user_id = ? AND issuer = ? AND link_id = ? AND link_generation = ?
			  AND pay_observed_at < ?`, observed, userID, issuer, link.ID, link.Generation, observed)
		return err
	}
	_, err := s.DB.ExecContext(ctx, `
		UPDATE dadg_identities
		SET pay_revision = ?, pay_valid_until = ?, pay_premium = ?, pay_max_cars = ?, pay_analytics = ?,
			pay_observed_at = CASE WHEN pay_observed_at > ? THEN pay_observed_at ELSE ? END
		WHERE user_id = ? AND issuer = ? AND link_id = ? AND link_generation = ?
		  AND (pay_revision < ? OR (pay_revision = ? AND pay_observed_at < ?))
		  AND (pay_valid_until <> 0 OR pay_observed_at < ?)`,
		*revision, rights.ValidUntil.UnixNano(), rights.Premium, rights.MaxCars, rights.Analytics,
		observed, observed, userID, issuer, link.ID, link.Generation, *revision, *revision, observed, observed)
	return err
}

// RenewDADGPay is called before a consumer reads the local lease or opens a
// transaction that uses it.
func (s *storeCore) RenewDADGPay(ctx context.Context, userID domain.UserID) {
	if s.renewBilling != nil && userID > 0 {
		s.renewBilling(ctx, userID)
	}
}

func (s *AccountRepo) ClaimDADGPayRenewal(ctx context.Context, userID domain.UserID, issuer string, now time.Time) (BillingLink, error) {
	var link BillingLink
	err := s.DB.QueryRowContext(ctx, `
		UPDATE dadg_identities SET pay_refresh_after = ?
		WHERE user_id = ? AND issuer = ? AND link_id <> '' AND link_generation > 0
		  AND pay_refresh_after <= ? AND pay_valid_until <= ?
		RETURNING link_id, link_generation`,
		now.Add(30*time.Second).UnixNano(), userID, issuer, now.UnixNano(), now.Add(10*time.Second).UnixNano()).
		Scan(&link.ID, &link.Generation)
	if errors.Is(err, sql.ErrNoRows) {
		return BillingLink{}, nil
	}
	return link, err
}
