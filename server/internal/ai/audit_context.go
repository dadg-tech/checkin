package ai

import (
	"context"

	"checkin/server/internal/domain"
)

// AuditStore is the read-only persistence port required to build an estimate
// audit context.
type AuditStore interface {
	Car(ctx context.Context) (domain.Car, error)
	RecentServiceLogs(ctx context.Context, limit int) ([]domain.ServiceLog, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
}

func LoadEstimateAuditInput(ctx context.Context, repo AuditStore, text, today string) (EstimateAuditInput, error) {
	car, err := repo.Car(ctx)
	if err != nil {
		return EstimateAuditInput{}, err
	}
	logs, err := repo.RecentServiceLogs(ctx, 25)
	if err != nil {
		return EstimateAuditInput{}, err
	}
	warranties, err := repo.Warranties(ctx, today)
	if err != nil {
		return EstimateAuditInput{}, err
	}

	input := EstimateAuditInput{
		EstimateText: text, CarName: car.Name, CarSpec: car.Spec, OdometerKm: car.OdometerKm, Today: today,
		ServiceLogs: make([]AuditServiceLog, 0, len(logs)),
		Warranties:  make([]AuditWarranty, 0, len(warranties)),
	}
	for _, log := range logs {
		input.ServiceLogs = append(input.ServiceLogs, AuditServiceLog{
			Title: log.Title, Date: log.DoneDate, OdometerKm: log.OdometerKm,
		})
	}
	for _, warranty := range warranties {
		if !warranty.Expired && warranty.StartDate <= today {
			input.Warranties = append(input.Warranties, AuditWarranty{
				Title: warranty.Title, EndDate: warranty.EndDate, EndKm: warranty.EndKm,
			})
		}
	}
	return input, nil
}
