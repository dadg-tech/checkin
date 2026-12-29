package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func pilotOfferByID(r pilot.Request, id int64) pilot.Offer {
	for _, o := range r.Offers {
		if o.ID == id {
			return o
		}
	}
	return pilot.Offer{}
}

func (s *ClubRepo) pilotPassEnd(ctx context.Context, tx *sql.Tx, d pilot.Draft, creating bool) (string, error) {
	var used int
	err := tx.QueryRowContext(ctx, `SELECT
        (SELECT count(*) FROM pilot_requests WHERE car_id=p.car_id AND pass_id=p.id AND state<>'cancelled')
        FROM pilot_requests p WHERE p.id=? AND p.car_id=? AND p.state='confirmed' AND p.kind='wash'`,
		d.PassID, s.scope.CarID).Scan(&used)
	if errors.Is(err, sql.ErrNoRows) {
		return "", pilot.ErrConflict
	}
	if err != nil {
		return "", err
	}
	pass, err := loadPilot(ctx, tx, s.isPG(), d.PassID)
	if err != nil {
		return "", err
	}
	offer := pilotOfferByID(pass, pass.Booking.OfferID)
	if offer.Visits != 4 || len(d.Partners) != 1 || d.Partners[0] != offer.Partner.ID || d.Class != pass.Class {
		return "", pilot.ErrConflict
	}
	end := domain.AddCalendarMonths(pass.Report.Date, 1)
	if creating && (used >= offer.Visits-1 || end <= pilot.Now()[:10]) {
		return "", pilot.ErrConflict
	}
	return end, nil
}

func (s PilotStore) availablePilotOptions(ctx context.Context, tx *sql.Tx, r *pilot.Request, now string) error {
	if err := s.car.pilotStock(ctx, tx, r.Needs); err != nil {
		var invalid *domain.ValidationError
		if !errors.As(err, &invalid) {
			return err
		}
		// The garage may have used this stock since the request was sent.
		// Turnkey offers remain available because the service supplies it all.
		r.StockUnavailable = true
	}
	end := ""
	if r.PassID > 0 {
		var err error
		end, err = s.car.pilotPassEnd(ctx, tx, r.Draft, false)
		if err != nil {
			return err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT o.id FROM pilot_offers o
        JOIN pilot_slots s ON s.partner_id=o.partner_id AND s.slot=`+sqlJSONExtractText(s.car.isPG(), "o.payload", "slot")+`
        WHERE o.request_id=?`, r.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	busy := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			return err
		}
		busy[id] = true
	}
	if err = rows.Err(); err != nil {
		return err
	}
	r.Offers = s.activeOffers(*r)
	for i := range r.Offers {
		o := &r.Offers[i]
		switch {
		case o.Slot <= now || end != "" && o.Slot >= end:
			o.Unavailable = "expired"
		case busy[o.ID]:
			o.Unavailable = "busy"
		}
	}
	r.Options = pilot.Options(*r, now)
	return nil
}

func samePilotOption(a, b pilot.Option) bool {
	return a.Mode == b.Mode && a.OfferID == b.OfferID && a.Total == b.Total && slices.Equal(a.Purchases, b.Purchases)
}

// Compare the work order with the last agreed service share. External
// purchases stay fixed and must not be added to a turnkey price.
func changedPilotReport(r pilot.Request) bool {
	if r.Kind != "maintenance" && r.Kind != "issue" {
		return false
	}
	offer := pilotOfferByID(r, r.Booking.OfferID)
	amount := offer.Labor
	if r.Booking.Mode == "turnkey" {
		amount = offer.Turnkey
	}
	details := cmp.Or(offer.Details, r.Scope, r.Title)
	if r.Agreement != nil {
		amount, details = r.Agreement.Amount, r.Agreement.Details
	}
	return amount != r.Report.Amount || details != r.Report.Details
}

func (s PilotStore) checkPilotSource(ctx context.Context, tx *sql.Tx, r pilot.Request, version string) error {
	_, current, err := s.car.pilotSource(ctx, tx, r.Draft)
	if err != nil {
		return err
	}
	if version != current {
		return pilot.ErrConflict
	}
	return nil
}

func (s PilotStore) bookPilot(ctx context.Context, tx *sql.Tx, r pilot.Request, choice pilot.Option) error {
	if err := s.availablePilotOptions(ctx, tx, &r, pilot.Now()); err != nil {
		return err
	}
	if !slices.ContainsFunc(r.Options, func(o pilot.Option) bool { return samePilotOption(o, choice) }) {
		return pilot.ErrConflict
	}
	o := pilotOfferByID(r, choice.OfferID)
	var slot string
	err := tx.QueryRowContext(ctx, `INSERT INTO pilot_slots(partner_id,slot,request_id)
        VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING slot`, o.Partner.ID, o.Slot, r.ID).Scan(&slot)
	if errors.Is(err, sql.ErrNoRows) {
		return pilot.ErrConflict
	}
	if err != nil {
		return err
	}
	raw, err := json.Marshal(choice)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE pilot_requests SET state='booked',booking=? WHERE id=?", string(raw), r.ID)
	return err
}

func (s PilotStore) Action(ctx context.Context, id int64, action string, choice pilot.Option, confirm pilot.Confirm) (pilot.Request, error) {
	var r pilot.Request
	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return r, err
	}
	defer tx.Rollback()
	if err = s.requireOwner(ctx, tx); err != nil {
		return r, err
	}
	var version string
	err = tx.QueryRowContext(ctx, "SELECT source_version FROM pilot_requests WHERE car_id=? AND id=?", s.car.scope.CarID, id).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, err
	}
	r, err = loadPilot(ctx, tx, s.car.isPG(), id)
	if err != nil {
		return r, err
	}
	switch action {
	case "book":
		if r.State == "booked" && samePilotOption(*r.Booking, choice) {
			return r, nil
		}
		if r.State != "open" {
			return r, pilot.ErrConflict
		}
		if err = s.checkPilotSource(ctx, tx, r, version); err != nil {
			return r, err
		}
		err = s.bookPilot(ctx, tx, r, choice)
	case "agree":
		if r.State != "booked" || confirm.Revision == nil {
			return r, pilot.ErrConflict
		}
		if r.Revision == nil && r.Agreement != nil && *r.Agreement == *confirm.Revision {
			return r, nil
		}
		if r.Revision == nil || *r.Revision != *confirm.Revision {
			return r, pilot.ErrConflict
		}
		if err = s.checkPilotSource(ctx, tx, r, version); err != nil {
			return r, err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE pilot_requests SET agreement=revision, revision=NULL WHERE id=?", id); err != nil {
			return r, err
		}
		if _, err = tx.ExecContext(ctx, "DELETE FROM pilot_notifications WHERE request_id=? AND event='revision'", id); err != nil {
			return r, err
		}
		service := pilotOfferByID(r, r.Booking.OfferID).Partner
		_, err = tx.ExecContext(ctx, "INSERT INTO pilot_notifications(request_id,partner_id,event) VALUES(?,?,'agreed')", id, service.ID)
	case "cancel":
		if r.State == "cancelled" {
			return r, nil
		}
		if r.State != "open" && r.State != "booked" {
			return r, pilot.ErrConflict
		}
		if _, err = tx.ExecContext(ctx, "DELETE FROM pilot_slots WHERE request_id=?", id); err != nil {
			return r, err
		}
		_, err = tx.ExecContext(ctx, "UPDATE pilot_requests SET state='cancelled', revision=NULL WHERE id=?", id)
	case "reject":
		if r.State == "booked" {
			return r, nil
		}
		if r.State != "reported" || r.Report == nil || *r.Report != confirm.Report {
			return r, pilot.ErrConflict
		}
		_, err = tx.ExecContext(ctx, "UPDATE pilot_requests SET state='booked',report=NULL WHERE id=?", id)
	case "confirm":
		if r.Report == nil || *r.Report != confirm.Report {
			return r, pilot.ErrConflict
		}
		if r.State == "confirmed" {
			return r, nil
		}
		if r.State != "reported" || !confirm.AcceptChanges && changedPilotReport(r) {
			return r, pilot.ErrConflict
		}
		err = s.car.confirmPilot(ctx, tx, r, version, confirm)
	default:
		return r, pilot.ErrConflict
	}
	if err != nil {
		return r, err
	}
	r, err = loadPilot(ctx, tx, s.car.isPG(), id)
	if err != nil {
		return r, err
	}
	return r, tx.Commit()
}
