package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func (s *IntegrationRepo) PartnerRequests(ctx context.Context, p pilot.Partner) ([]pilot.Request, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT r.id FROM pilot_requests r JOIN cars c ON c.id=r.car_id
 WHERE c.archived_at IS NULL AND r.state IN ('open','booked','reported')
 AND ? IN (`+sqlJSONPathInTexts(s.IsPostgres(), "r.draft", "partners")+`)
 AND NOT EXISTS(SELECT 1 FROM pilot_declines d WHERE d.request_id=r.id AND d.partner_id=?)
 ORDER BY r.id DESC`, p.ID, p.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	var requests []pilot.Request
	for _, id := range ids {
		r, err := loadPilot(ctx, tx, s.IsPostgres(), id)
		if err != nil {
			return nil, err
		}
		if filterRequestForPartner(&r, p) {
			requests = append(requests, r)
		}
	}
	return requests, nil
}

func bookedPartner(r pilot.Request, p pilot.Partner) bool {
	if p.Kind == "shop" {
		return slices.ContainsFunc(r.Booking.Purchases, func(item pilot.Purchase) bool {
			return pilotOfferByID(r, item.OfferID).Partner.ID == p.ID
		})
	}
	return pilotOfferByID(r, r.Booking.OfferID).Partner.ID == p.ID
}

func filterRequestForPartner(r *pilot.Request, p pilot.Partner) bool {
	if r.Booking != nil && !bookedPartner(*r, p) {
		return false
	}
	// Only the fields used on the partner's card leave the store.
	*r = pilot.Request{
		ID: r.ID, State: r.State, Title: r.Title, Vehicle: r.Vehicle,
		Draft:  pilot.Draft{Kind: r.Kind, Class: r.Class, Note: r.Note, Scope: r.Scope, Needs: r.Needs, PassID: r.PassID},
		Offers: r.Offers, Booking: r.Booking, Revision: r.Revision, Agreement: r.Agreement,
	}
	if p.Kind == "shop" && r.Booking != nil {
		service := pilotOfferByID(*r, r.Booking.OfferID).Partner
		r.DeliveryTo = service.Name + ", " + service.Address
	}
	r.Offers = slices.DeleteFunc(r.Offers, func(o pilot.Offer) bool { return o.Partner.ID != p.ID })
	for i := range r.Needs {
		n := &r.Needs[i]
		if p.Kind == "shop" {
			n.Quantity -= n.FromStock
			if n.Quantity == 0 {
				// Keep the index for /parts without revealing stock-only items.
				n.Name, n.Unit = "", ""
			}
		}
		n.SupplyID, n.FromStock = 0, 0
	}
	if r.Booking == nil {
		return true
	}
	b := r.Booking
	b.Total = 0
	if p.Kind == "shop" {
		r.Revision, r.Agreement = nil, nil
		b.OfferID = 0
		b.Purchases = slices.DeleteFunc(b.Purchases, func(line pilot.Purchase) bool {
			return pilotOfferByID(*r, line.OfferID).ID == 0
		})
	} else {
		b.Purchases = nil
	}
	return true
}

func (s *storeCore) partnerUpdate(ctx context.Context, p pilot.Partner, id, update int64, apply func(*sql.Tx, pilot.Request) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, "INSERT INTO pilot_updates(partner_id,update_id) VALUES(?,?) ON CONFLICT DO NOTHING", p.ID, update)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return err
	}
	var allowed bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pilot_requests r JOIN cars c ON c.id=r.car_id
 WHERE r.id=? AND c.archived_at IS NULL AND ? IN (`+sqlJSONPathInTexts(s.IsPostgres(), "r.draft", "partners")+`)
 AND NOT EXISTS(SELECT 1 FROM pilot_declines d WHERE d.request_id=r.id AND d.partner_id=?))`, id, p.ID, p.ID).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return ErrNotFound
	}
	request, err := loadPilot(ctx, tx, s.IsPostgres(), id)
	if err != nil {
		return err
	}
	if err = apply(tx, request); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *IntegrationRepo) PartnerOffer(ctx context.Context, p pilot.Partner, id int64, o pilot.Offer, update int64) error {
	return s.partnerUpdate(ctx, p, id, update, func(tx *sql.Tx, r pilot.Request) error {
		if r.State != "open" {
			return pilot.ErrConflict
		}
		o.ID, o.Partner = 0, p
		now := pilot.Now()
		if err := pilot.ValidateOffer(r, o, now); err != nil {
			return err
		}
		for _, old := range r.Offers {
			if old.Partner.ID == p.ID && (old.Slot == o.Slot || p.Kind == "shop" && old.Slot > now) {
				return pilot.ErrConflict
			}
		}
		if p.Kind != "shop" {
			var busy bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM pilot_slots WHERE partner_id=? AND slot=?)", p.ID, o.Slot).Scan(&busy); err != nil {
				return err
			}
			if busy {
				return pilot.ErrConflict
			}
		}
		data, err := json.Marshal(o)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO pilot_offers(request_id,partner_id,payload) VALUES(?,?,?)", id, p.ID, string(data))
		return err
	})
}

func (s *IntegrationRepo) PartnerReport(ctx context.Context, p pilot.Partner, id int64, report pilot.Report, update int64) error {
	return s.partnerUpdate(ctx, p, id, update, func(tx *sql.Tx, r pilot.Request) error {
		if r.State != "booked" || p.Kind == "shop" || r.Revision != nil {
			return pilot.ErrConflict
		}
		chosen := pilotOfferByID(r, r.Booking.OfferID)
		if chosen.Partner.ID != p.ID {
			return pilot.ErrConflict
		}
		if err := domain.ValidateDate("date", report.Date); err != nil {
			return err
		}
		now := pilot.Now()
		if report.Date < chosen.Slot[:10] || report.Date > now[:10] || chosen.Slot > now {
			return &domain.ValidationError{Field: "date", Message: "Наряд доступен после начала визита. Проверьте дату."}
		}
		if err := validatePartnerAmount(r, report.Amount); err != nil {
			return err
		}
		report.Details = strings.TrimSpace(report.Details)
		if report.WarrantyMonths < 0 || report.WarrantyMonths > 120 || report.Details == "" || len([]rune(report.Details)) > 400 {
			return &domain.ValidationError{Field: "details", Message: "Укажите работы до 400 символов и гарантию от 0 до 120 месяцев."}
		}
		raw, err := json.Marshal(report)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE pilot_requests SET state='reported',report=? WHERE id=?`, string(raw), id)
		return err
	})
}

func validatePartnerAmount(r pilot.Request, amount int64) error {
	if amount < 0 || amount > int64(domain.MaxExpectedAmountKopecks) || (amount == 0) != (r.PassID > 0) {
		return &domain.ValidationError{Field: "amountKopecks", Message: "Укажите сумму без покупок в магазинах. По абонементу укажите 0."}
	}
	return nil
}

func (s *IntegrationRepo) PartnerRevise(ctx context.Context, p pilot.Partner, id int64, change pilot.Revision, update int64) error {
	return s.partnerUpdate(ctx, p, id, update, func(tx *sql.Tx, r pilot.Request) error {
		if r.State != "booked" || r.Revision != nil || p.Kind != "service" || !bookedPartner(r, p) {
			return pilot.ErrConflict
		}
		if err := validatePartnerAmount(r, change.Amount); err != nil {
			return err
		}
		change.ID = update
		change.Details = strings.TrimSpace(change.Details)
		if change.Details == "" || len([]rune(change.Details)) > 400 {
			return &domain.ValidationError{Field: "details", Message: "Укажите новый состав работ в пределах 400 символов."}
		}
		raw, err := json.Marshal(change)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE pilot_requests SET revision=? WHERE id=?", string(raw), id); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "DELETE FROM pilot_notifications WHERE request_id=? AND event='agreed'", id); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO pilot_notifications(request_id,event) VALUES(?,'revision')", id)
		return err
	})
}

func (s *IntegrationRepo) PartnerDecline(ctx context.Context, p pilot.Partner, id, update int64) error {
	return s.partnerUpdate(ctx, p, id, update, func(tx *sql.Tx, r pilot.Request) error {
		event := "declined"
		switch r.State {
		case "open":
			// Other recipients may still respond.
			if _, err := tx.ExecContext(ctx, "DELETE FROM pilot_notifications WHERE request_id=? AND partner_id=? AND event='open'", id, p.ID); err != nil {
				return err
			}
		case "booked":
			// Only a participant in the selected package may cancel it.
			if !bookedPartner(r, p) {
				return pilot.ErrConflict
			}
			event = "partner_cancelled"
			if _, err := tx.ExecContext(ctx, "DELETE FROM pilot_slots WHERE request_id=?", id); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE pilot_requests SET state='cancelled', revision=NULL WHERE id=?", id); err != nil {
				return err
			}
		default:
			return pilot.ErrConflict
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO pilot_declines(request_id,partner_id) VALUES(?,?)", id, p.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO pilot_notifications(request_id,event) VALUES(?,?)", id, event)
		return err
	})
}
