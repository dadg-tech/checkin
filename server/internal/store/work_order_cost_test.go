package store

import (
	"errors"
	"slices"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestLinkedServicePaymentInNormAndOwnershipCost(t *testing.T) {
	t.Parallel()
	for _, source := range []string{"maintenance", "order", "telegram"} {
		t.Run(source, func(t *testing.T) {
			t.Parallel()
			_, car, ctx := setupIntakeTest(t)
			for _, month := range []string{"09", "10", "11"} {
				recordPayment(t, car, "2025-"+month+"-01", domain.Fuel, 200_000)
			}
			const date = "2025-12-01"
			item := insertPlanItem(t, car, "Замена масла в двигателе", new(date), nil, new(domain.Kopecks(365_000)))
			order := WorkOrderInput{PaidDate: date, PaidKopecks: 365_000}
			if source == "telegram" {
				batch, err := car.SaveTelegramIntake(ctx, 777, 99, domain.IntakeData{
					Date: date, Category: domain.Service, Amount: order.PaidKopecks,
					Works: []domain.IntakeWorkItem{{Title: "Замена моторного масла"}},
				}, nil)
				if err != nil || batch.Expense == nil || len(batch.ServiceLogs) != 1 || len(batch.UpdatedMaintenance) != 1 {
					t.Fatalf("intake = %+v, %v", batch, err)
				}
				log := batch.ServiceLogs[0]
				order.ExpenseID = batch.Expense.ID
				order.Works = []WorkOrderLine{{Title: log.Title, ServiceLogID: &log.ID}}
			} else {
				order.ExpenseID = recordPayment(t, car, date, domain.Service, order.PaidKopecks).ID
				order.Works = []WorkOrderLine{{Title: "Замена масла", MaintenanceItemID: &item}}
			}
			if source == "maintenance" {
				_, _, err := car.CompleteMaintenance(ctx, item, domain.CompleteMaintenanceInput{
					WorkInput: domain.WorkInput{DoneDate: date, ExpenseID: &order.ExpenseID},
				}, "link", date, nil)
				if err != nil {
					t.Fatal(err)
				}
			} else if _, _, err := car.CommitWorkOrder(ctx, order, "visit", date); err != nil {
				t.Fatal(err)
			}
			// Ten days of a 365-day service, plus one unallocated shared payment.
			shared := recordPayment(t, car, date, domain.Service, 12_345)
			if _, _, err := car.CommitWorkOrder(ctx, WorkOrderInput{
				ExpenseID: shared.ID, PaidKopecks: shared.Amount, PaidDate: date,
				Works: []WorkOrderLine{{Title: "Осмотр"}, {Title: "Диагностика"}},
			}, "shared", date); err != nil {
				t.Fatal(err)
			}
			summary, err := car.summary(ctx, "2025-12", domain.SummaryMonth, time.Date(2025, 12, 10, 0, 0, 0, 0, time.UTC))
			if err != nil {
				t.Fatal(err)
			}
			norm, cost := summary.MonthlyNorm, summary.OwnershipCost
			if norm == nil || norm.RegularKopecks.String() != "200000" || norm.OneOffKopecks.String() != "377345" ||
				norm.ReserveKopecks.Cmp(summary.Forecast.MonthlyReserveKopecks) != 0 || cost == nil ||
				cost.ServiceKopecks.String() != "10000" || cost.OtherKopecks.String() != "12345" ||
				summary.TotalKopecks.String() != "377345" {
				t.Fatalf("norm = %+v, cost = %+v, paid = %v", norm, cost, summary.TotalKopecks)
			}
		})
	}
}

func TestTirePurchaseAndServiceCannotSharePayment(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	linkTires := func(order WorkOrderInput) error {
		return car.UpdateTireSet(ctx, domain.SummerTires, domain.TireSetDetails{
			PurchaseDate: &order.PaidDate, PurchaseExpenseID: &order.ExpenseID, LifespanKm: new(int64(40000)),
		})
	}
	tires := orderForTest(t, ctx, car)
	if err := linkTires(tires); err != nil {
		t.Fatal(err)
	}
	if view, err := car.ServiceMap(ctx); err != nil || !slices.Contains(view.UnavailablePaymentIDs, tires.ExpenseID) {
		t.Fatalf("tire payment not reserved: %v, %v", view.UnavailablePaymentIDs, err)
	}
	if _, created, err := car.CommitWorkOrder(ctx, tires, "tires", visitDay); err == nil || created {
		t.Fatal("applied a tire purchase to a work order")
	}
	work := orderForTest(t, ctx, car)
	visit, _, err := car.CommitWorkOrder(ctx, work, "work", visitDay)
	if err != nil {
		t.Fatal(err)
	}
	assertReserved := func(payment WorkOrderInput) {
		t.Helper()
		var validation *domain.ValidationError
		if err := linkTires(payment); !errors.As(err, &validation) || validation.Field != "purchaseExpenseId" {
			t.Fatalf("expected reserved service payment, got %v", err)
		}
	}
	assertReserved(work)
	if _, err := car.DeleteServiceLogWithAttachments(ctx, visit.LogIDs[0]); err != nil {
		t.Fatal(err)
	}
	assertReserved(work)

	job := orderForTest(t, ctx, car)
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Title: "Замена свечей", Kind: domain.LogService,
		WorkInput: domain.WorkInput{DoneDate: visitDay, ExpenseID: &job.ExpenseID},
	}, "single"); err != nil {
		t.Fatal(err)
	}
	assertReserved(job)
}
