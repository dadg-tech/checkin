package store

import (
	"context"
	"database/sql"
	"strings"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func pilotWork(r pilot.Request, c pilot.Confirm) (domain.WorkInput, error) {
	work := domain.WorkInput{DoneDate: c.Report.Date, OdometerKm: c.OdometerKm, Supplies: c.Supplies, Comment: c.Report.Details}
	amount := domain.Kopecks(c.Report.Amount)
	if amount < 0 || amount > domain.MaxExpectedAmountKopecks || r.PassID > 0 && amount != 0 || r.PassID == 0 && amount == 0 {
		return work, pilot.ErrConflict
	}
	available := map[int64]int64{}
	if r.Booking.Mode == "basket" || r.Booking.Mode == "original" {
		for _, need := range r.Needs {
			available[need.SupplyID] = need.FromStock
		}
		partsAndDelivery := r.Booking.Total - pilotOfferByID(r, r.Booking.OfferID).Labor
		amount += domain.Kopecks(partsAndDelivery)
	}
	for _, use := range c.Supplies {
		if use.Quantity <= 0 || use.Quantity > available[use.SupplyID] {
			return work, &domain.ValidationError{Field: "supplies", Message: "Подтвердите расходники из этой заявки."}
		}
		delete(available, use.SupplyID)
	}
	if amount > 0 {
		work.Amount = &amount
	}
	return work, nil
}

func (s *ClubRepo) confirmPilot(ctx context.Context, tx *sql.Tx, r pilot.Request, version string, c pilot.Confirm) error {
	today := pilot.Now()[:10]
	if c.Report.Date > today {
		return pilot.ErrConflict
	}
	if r.PassID > 0 {
		end, err := s.pilotPassEnd(ctx, tx, r.Draft, false)
		if err != nil {
			return err
		}
		if c.Report.Date >= end {
			return pilot.ErrConflict
		}
	}
	work, err := pilotWork(r, c)
	if err != nil {
		return err
	}
	total := work.Amount
	additional, err := s.preparePilotPayments(ctx, tx, r, &work, c.Payments)
	if err != nil {
		return err
	}
	logCtx := ctx
	if len(additional) > 0 {
		logCtx = deferServiceWebhook(ctx)
	}
	var log domain.ServiceLog
	switch r.Kind {
	case "maintenance":
		if err := s.requireAuthor(ctx, tx, "maintenance_items", r.SourceID); err != nil {
			return err
		}
		item, err := maintenanceByID(ctx, tx, s.scope.CarID, r.SourceID)
		if err != nil {
			return err
		}
		if item.UpdatedAt != version || item.Kind != domain.MaintenanceService {
			return pilot.ErrConflict
		}
		result, err := s.completeMaintenanceTx(logCtx, tx, item, domain.CompleteMaintenanceInput{WorkInput: work}, "", today, nil)
		if err != nil {
			return err
		}
		log = result.Log
	case "issue":
		issue, current, err := s.pilotIssueWithVersion(ctx, tx, r.SourceID)
		if err != nil {
			return err
		}
		if current != version {
			return pilot.ErrConflict
		}
		result, err := s.resolveIssueTx(logCtx, tx, issue, domain.ResolveIssueInput{WorkInput: work}, "", today)
		if err != nil {
			return err
		}
		log = result.Log
	case "wash", "detailing":
		input := domain.CreateServiceLogInput{Kind: domain.LogService, Title: r.Title, WorkInput: work}
		if err = domain.ValidateCreateServiceLog(input); err != nil {
			return err
		}
		result, err := maintenance.AppendLog(logCtx, workTx{&MaintenanceRepo{s.carCore}, tx, "", "pilot"}, maintenance.NewServiceLog(input.Kind, r.Title, work), nil, domain.Wash, nil)
		if err != nil {
			return err
		}
		log = result.Log
	default:
		return pilot.ErrConflict
	}
	if err := s.linkPilotPayments(ctx, tx, log.ID, additional, total); err != nil {
		return err
	}
	if c.Report.WarrantyMonths != 0 {
		w := domain.WarrantyInput{ServiceLogID: &log.ID, Title: strings.Join(strings.Fields(r.Title), " "), StartDate: log.DoneDate, Months: int64(c.Report.WarrantyMonths)}
		if err = saveWarrantyTx(ctx, tx, s.scope.CarID, newRecordUUID(), w, today); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE pilot_requests SET state='confirmed',log_id=? WHERE car_id=? AND id=?", log.ID, s.scope.CarID, r.ID)
	return err
}
