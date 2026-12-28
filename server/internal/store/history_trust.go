package store

import (
	"context"

	"checkin/server/internal/domain"
)

// historyTransparency computes the public trust summary from the same
// technical works and odometer readings rendered in dossiers and offers.
func historyTransparency(ctx context.Context, db rowsQuerier, pg bool, carID domain.CarID) (domain.TransparencyIndex, error) {
	today := domain.Today()
	works, _, err := queryServiceBookWorks(ctx, db, pg, carID, today, false, false)
	if err != nil {
		return domain.TransparencyIndex{}, err
	}
	readings, err := queryServiceBookReadings(ctx, db, carID, today)
	if err != nil {
		return domain.TransparencyIndex{}, err
	}
	entries := make([]domain.VerificationEntry, 0, len(works)+len(readings))
	for _, work := range works {
		entries = append(entries, domain.VerificationEntry{Level: work.verification, Archived: work.Archived})
	}
	for _, reading := range readings {
		entries = append(entries, domain.VerificationEntry{Level: reading.verification, Archived: reading.Archived})
	}
	return domain.ComputeTransparencyIndex(entries), nil
}
