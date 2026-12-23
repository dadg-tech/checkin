package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

type BMWClubMileageConsent struct {
	Consent bool   `json:"consent"`
	Variant string `json:"variant"`
}

func (s *CarStore) ShareClubIssueMileage(ctx context.Context, input BMWClubMileageConsent) error {
	if !s.clubOwner(ctx) {
		return ErrCarForbidden
	}
	if !input.Consent || !clubVariant.MatchString(input.Variant) {
		return &domain.ValidationError{Field: "consent", Message: "Подтвердите участие в прогнозе для выбранной модификации."}
	}
	result, err := s.DB.ExecContext(ctx, `
		UPDATE bmw_club_consent SET issue_mileage_consented_at=COALESCE(issue_mileage_consented_at, ?)
		WHERE car_id=? AND variant=? AND EXISTS(
			SELECT 1 FROM cars WHERE id=bmw_club_consent.car_id AND user_id=? AND archived_at IS NULL
		)`, domain.Timestamp(), s.scope.CarID, input.Variant, s.scope.UserID)
	return checkDeleted(result, err)
}

func (s *CarStore) WithdrawClubIssueMileage(ctx context.Context) error {
	if !s.clubOwner(ctx) {
		return ErrCarForbidden
	}
	_, err := s.DB.ExecContext(ctx, `
		UPDATE bmw_club_consent SET issue_mileage_consented_at=NULL WHERE car_id=? AND
			EXISTS(SELECT 1 FROM cars WHERE id=bmw_club_consent.car_id AND user_id=?)`, s.scope.CarID, s.scope.UserID)
	return err
}

type clubMileageBand struct {
	StartsInKm int        `json:"startsInKm,omitempty"`
	FromKm     int        `json:"fromKm"`
	ToKm       int        `json:"toKm"`
	Zones      []clubZone `json:"zones,omitempty"`
}

const issueBandKm = 10000

func (r *BMWClubReport) forecast(ctx context.Context, tx *sql.Tx, pg bool, id domain.CarID, cohortSize int) error {
	var km int
	err := tx.QueryRowContext(ctx, `
		SELECT c.odometer_km, b.issue_mileage_consented_at IS NOT NULL
		FROM bmw_club_consent b JOIN cars c ON c.id=b.car_id WHERE b.car_id=?`, id).
		Scan(&km, &r.ShareIssueMileage)
	if err != nil || km < 1 || km > 9999999 {
		return err
	}
	// The range depends only on the reader's car. Even a small cohort gets
	// the same empty bands. No client-supplied cuts or city filters.
	first := km / issueBandKm
	for b := first; b <= first+1 && b*issueBandKm <= 9999999; b++ {
		r.IssueForecast = append(r.IssueForecast, clubMileageBand{
			FromKm: max(1, b*issueBandKm), ToKm: (b+1)*issueBandKm - 1,
			StartsInKm: max(0, b*issueBandKm-km),
		})
	}
	if cohortSize < clubMinOwners {
		return nil
	}
	// Partition the existing per-zone totals into disjoint mileage bands,
	// counting each owner once per zone at the lowest eligible mileage.
	// Keep owners without a shareable reading in the hidden remainder.
	// Suppress the entire breakdown if subtracting all publishable bands
	// from the overall issue count would isolate fewer than the privacy threshold.
	rows, err := tx.QueryContext(ctx, clubCohort+`,
		per_owner AS (
			SELECT z.value zone, c.car_id,
				min(CASE WHEN b.issue_mileage_consented_at IS NOT NULL
					AND i.created_by_user_id = car.user_id
					AND i.reported_odometer_km BETWEEN 1 AND 9999999
					THEN i.reported_odometer_km END) / ?4 AS band
			FROM cohort c JOIN cars car ON car.id=c.car_id
			JOIN bmw_club_consent b ON b.car_id=c.car_id
			JOIN car_issues i ON i.car_id=c.car_id JOIN `+sqlJSONEachTexts(pg, "i.service_zones", "z")+` ON TRUE
			WHERE i.reported_date BETWEEN ?2 AND ?3
			GROUP BY z.value, c.car_id
		), counts AS (
			SELECT zone, band, count(*) n FROM per_owner GROUP BY zone, band
		), protected AS (
			SELECT zone, band, n, sum(CASE WHEN band IS NULL OR n<?5 THEN n ELSE 0 END)
				OVER (PARTITION BY zone) AS hidden FROM counts
		)
		SELECT zone, band, n FROM protected
		WHERE band BETWEEN ?6 AND ?6+1 AND n>=?5 AND (hidden=0 OR hidden>=?5)
		ORDER BY band, n / ?5 DESC, zone`, clubCohortPattern(r.Variant), r.From, r.To, issueBandKm, clubMinOwners, first)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var zone clubZone
		var b int
		if err = rows.Scan(&zone.Zone, &b, &zone.Owners); err != nil {
			return err
		}
		if domain.ValidateServiceZones([]domain.ServiceZone{zone.Zone}) != nil {
			continue
		}
		zone.Owners = ownerBand(zone.Owners)
		band := &r.IssueForecast[b-first]
		band.Zones = append(band.Zones, zone)
	}
	return rows.Err()
}
