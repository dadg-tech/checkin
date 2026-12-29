package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestLedgerMigration(t *testing.T) {
	db, provider := migrationDB(t, 109)
	ctx := t.Context()
	car := migrationCar(t, db, 101)
	migrationExec(t, db, `INSERT INTO expenses(car_id,entry_date,category,amount_kopecks,created_at,updated_at) VALUES (?, '2026-01-01','other',113,'','')`, car.scope.CarID)
	if _, err := provider.UpTo(ctx, 110); err != nil {
		t.Fatal(err)
	}
	if got := migrationValue[int](t, db, `SELECT count(*) FROM expenses e JOIN cars c ON c.id=e.car_id WHERE c.currency='RUB' AND ledger_currency='RUB' AND exchange_json IS NULL AND amount_kopecks=113`); got != 1 {
		t.Fatal("legacy expense changed")
	}
	if _, err := provider.DownTo(ctx, 109); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 110); err != nil {
		t.Fatal(err)
	}
	foreign := migrationCar(t, db, 102)
	migrationExec(t, db, `UPDATE cars SET currency='USD' WHERE id=?`, foreign.scope.CarID)
	if err := foreign.JoinBMWClub(ctx, BMWClubConsent{true, "G28/320LI/B48", ""}); err == nil {
		t.Fatal("foreign ledger joined RUB price cohort")
	}
	if _, err := provider.DownTo(ctx, 109); err == nil {
		t.Fatal("downgrade erased foreign ledger")
	}
	if code, err := foreign.Currency(ctx); err != nil || code != "USD" {
		t.Fatalf("currency after failed downgrade = %q, %v", code, err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestCurrencyChangeGuardIncludesValuationsAndFinancing(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	for i, kind := range []string{"valuation", "financing", "quote"} {
		t.Run(kind, func(t *testing.T) {
			telegramID := int64(301 + i)
			user, err := db.EnsureDevGuest(ctx, telegramID, "Владелец")
			if err != nil {
				t.Fatal(err)
			}
			scope := migrationActiveCar(t, db, user.ID)
			car := db.ForCar(scope)
			switch kind {
			case "valuation":
				if _, err := car.SaveValuation(ctx, domain.ValuationInput{
					ValuedOn: "2026-01-15", AmountKopecks: 2_500_000, Source: domain.ValuationManual,
				}); err != nil {
					t.Fatal(err)
				}
			case "financing":
				if _, err := car.SaveFinancing(ctx, domain.FinancingInput{
					Kind: domain.FinancingLoan, PrincipalKopecks: 1_000_000, AnnualRateBps: 1200,
					TermMonths: 12, StartDate: "2026-01-01", ScheduleType: domain.ScheduleAnnuity,
				}); err != nil {
					t.Fatal(err)
				}
			case "quote":
				if _, err := car.CreatePartQuote(ctx, domain.PartQuoteInput{
					OEMNumber: "AB  12", PartNumber: "PN-1", Kind: domain.PartQuoteOEM, PriceKopecks: 10_000,
				}); err != nil {
					t.Fatal(err)
				}
			case "handoff":
				if _, err := car.CreateHandoff(ctx, domain.CreateHandoffInput{
					WorkshopName: "PitStop",
				}, time.Date(2026, 12, 27, 15, 0, 0, 0, time.UTC)); err != nil {
					t.Fatal(err)
				}
			}
			err = car.FinishOnboarding(ctx, domain.OnboardingInput{
				CarSetup: domain.CarSetup{
					Currency:        "USD",
					CarProfileInput: domain.CarProfileInput{Name: "Demo"},
				},
			}, domain.Today(), domain.Today())
			var validation *domain.ValidationError
			if !errors.As(err, &validation) || validation.Field != "currency" {
				t.Fatalf("currency change with %s = %v, want currency validation error", kind, err)
			}
			if currency := migrationValue[string](t, db, `SELECT currency FROM cars WHERE id = ?`, scope.CarID); currency != "RUB" {
				t.Fatalf("currency after rejected change = %q", currency)
			}
		})
	}
}
