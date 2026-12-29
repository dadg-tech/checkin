package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

type fuelCandidate struct {
	fill              fuelFill
	missing           string
	afterKm, beforeKm int64
}

// Keep the last pair of full tanks and the open tail. Unlike fuelInterval,
// retain missing volumes so we can identify the break, never estimate a rate.
type fuelProgress struct {
	full, partial   fuelFill
	previousKm      int64
	missingPartials int
	closed          fuelCandidate
	guidance        string
}

func (p *fuelProgress) add(fill fuelFill, rate *float64) {
	if fill.unknown {
		*p = fuelProgress{}
		return
	}
	if fill.missed {
		*p = fuelProgress{guidance: "missed"}
	}
	if !fill.full {
		if p.full.id != 0 && !fill.ml.Valid {
			p.partial = fill
			p.missingPartials++
		}
		if p.guidance == "" && p.closed.fill.id == 0 && p.full.id != 0 {
			p.guidance = "nextFull"
		}
		return
	}

	next := fuelProgress{full: fill, previousKm: p.full.km.Int64}
	switch {
	case rate != nil:
		// A newer reading supersedes all earlier gaps.
	case p.full.id == 0:
		next.guidance = "nextFull"
		if p.guidance == "missed" {
			next.guidance = "missed"
		} else if !fill.km.Valid {
			next.closed = fuelCandidate{fill: fill, missing: missingFullFields(fill)}
		}
	case p.full.km.Valid && fill.km.Valid && fill.km.Int64 <= p.full.km.Int64,
		!fill.km.Valid && p.full.km.Int64 >= 9_999_999,
		!p.full.km.Valid && !fill.km.Valid && p.previousKm >= 9_999_998,
		!p.full.km.Valid && fill.km.Valid && fill.km.Int64 <= p.previousKm+1:
		next.guidance = "odometer"
	default:
		// Only the starting mileage matters at the first full tank. Among
		// blockers of this interval prefer the newest by (entry_date, id).
		count := p.missingPartials
		if !p.full.km.Valid {
			next.closed = fuelCandidate{fill: p.full, missing: "odometer", afterKm: p.previousKm, beforeKm: fill.km.Int64}
			count++
		}
		if p.missingPartials > 0 {
			// These bounds apply if the driver changes this fill to a full tank.
			next.closed = fuelCandidate{fill: p.partial, missing: "liters", afterKm: p.full.km.Int64, beforeKm: fill.km.Int64}
		}
		if !fill.km.Valid || !fill.ml.Valid {
			next.closed = fuelCandidate{fill: fill, missing: missingFullFields(fill), afterKm: p.full.km.Int64}
			count++
		}
		if count > 1 {
			next.guidance = "multiple"
		}
	}
	*p = next
}

func missingFullFields(fill fuelFill) string {
	switch {
	case fill.ml.Valid:
		return "odometer"
	case fill.km.Valid:
		return "liters"
	default:
		return "both"
	}
}

func (p fuelProgress) suggestion() (fuelCandidate, string) {
	// Finish the latest closed interval before preparing for the next one.
	if p.closed.fill.id == 0 && p.missingPartials > 0 && p.full.km.Valid {
		return fuelCandidate{fill: p.partial, missing: "liters", afterKm: p.full.km.Int64}, "nextFull"
	}
	return p.closed, p.guidance
}

var ErrFuelCompletionChanged = errors.New("fuel completion changed")

func (s *ExpenseRepo) checkFuelCompletion(ctx context.Context, tx *sql.Tx, expected domain.FuelCompletionCheck, e domain.Expense) error {
	month, err := domain.ParseMonth(expected.Month)
	if err != nil {
		return err
	}
	from, to := FuelHistoryRange(month)
	history, err := s.fuelHistory(ctx, tx, from, to)
	if err != nil {
		return err
	}
	c := history.Completion
	if c == nil || c.ID != e.ID || c.UpdatedAt != expected.UpdatedAt || c.Reconciled != expected.Reconciled {
		return ErrFuelCompletionChanged
	}
	if e.Category != domain.Fuel || e.Amount != c.Amount || e.Date != c.Date {
		return &domain.ValidationError{Field: "fuelCompletion", Message: "Для изменения оплаты откройте запись в журнале."}
	}
	if km := e.OdometerKm; km != nil {
		if err := domain.ValidateReading(*km, e.Date); err != nil {
			return err
		}
		if e.IsFullTank && !e.MissedPrevious && *km <= c.AfterKm {
			return &domain.ValidationError{Field: "odometerKm", Message: "Пробег должен быть больше " + domain.FormatOdometerRU(c.AfterKm) + "."}
		}
		if e.IsFullTank && c.BeforeKm > 0 && *km >= c.BeforeKm {
			return &domain.ValidationError{Field: "odometerKm", Message: "Пробег должен быть меньше " + domain.FormatOdometerRU(c.BeforeKm) + "."}
		}
	}
	return nil
}
