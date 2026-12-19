package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func confirmClubPrice(t *testing.T, car *CarStore, key, date string, price PriceBreakdown) WorkOrderResult {
	t.Helper()
	ctx := WithActor(t.Context(), car.scope.UserID)
	amount := domain.Kopecks(price.LaborKopecks + price.MaterialsKopecks)
	payment := recordPayment(t, car, date, domain.Service, amount)
	visit, created, err := car.CommitWorkOrder(ctx, WorkOrderInput{
		ExpenseID: payment.ID, PaidDate: date, PaidKopecks: amount, Text: "Private document",
		Works: []WorkOrderLine{{Title: "Private title", Amount: &amount, PriceBreakdown: &price}},
	}, key, date)
	if err != nil || !created || len(visit.LogIDs) != 1 || visit.PriceBreakdowns[visit.LogIDs[0]] != price {
		t.Fatalf("commit price at %s: %+v, %t, %v", key, visit, created, err)
	}
	return visit
}

func TestBMWClubPriceGroups(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	read := func() []ClubPrice {
		t.Helper()
		report, err := owner.BMWClub(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(report)
		if err != nil || strings.Contains(string(raw), "Private") {
			t.Fatalf("unsafe club response %s, %v", raw, err)
		}
		return report.Prices
	}
	join := func(car *CarStore, variant, city string) {
		t.Helper()
		if err := car.JoinBMWClub(ctx, BMWClubConsent{true, variant, city}); err != nil {
			t.Fatal(err)
		}
	}
	const variant = "G28/320LI/B48"
	const town = "Казань"
	join(owner, variant, town)
	for i := range 10 {
		car := owner
		if i != 0 {
			car = provisionTestCar(t, db, int64(900+i))
			if i%2 == 0 {
				join(car, "G28/325LI/B48", town)
			} else {
				join(car, variant, town)
			}
		}
		// Totals are constant, but labor and materials have opposite ordering.
		labor := 100_000 + int64(i)*20_000
		confirmClubPrice(t, car, "older", "2025-12-01", PriceBreakdown{"engine_oil", 1_000_000, 0, true})
		confirmClubPrice(t, car, "visit", "2026-11-30", PriceBreakdown{"engine_oil", labor, 500_000 - labor, true})
		confirmClubPrice(t, car, "private", "2026-11-30", PriceBreakdown{"engine_oil", 1, 0, false})
		confirmClubPrice(t, car, "current", "2026-12-01", PriceBreakdown{"engine_oil", 1, 0, true})
		confirmClubPrice(t, car, "too-old", "2025-11-30", PriceBreakdown{"front_pads", labor, 0, true})
		if i == 8 {
			duplicate := secondIntakeCar(t, db, owner)
			join(duplicate, variant, town)
			confirmClubPrice(t, duplicate, "other-car", visitDay, PriceBreakdown{"engine_oil", labor, 100000, true})
			other := provisionTestCar(t, db, 999)
			join(other, "G28/325LI/B46", town)
			confirmClubPrice(t, other, "other-model", visitDay, PriceBreakdown{"engine_oil", labor, 100000, true})
			if prices := read(); len(prices) != 0 {
				t.Fatalf("published with fewer than ten owners in this cohort: %+v", prices)
			}
		}
	}
	prices := read()
	want := ClubPrice{
		Operation: "engine_oil", WithMaterials: true, Owners: 10,
		Labor:     ClubRange{150_000, 190_000, 240_000},
		Materials: ClubRange{270_000, 310_000, 360_000},
		Total:     ClubRange{500_000, 500_000, 500_000},
	}
	if len(prices) != 2 || prices[0] != want {
		t.Fatalf("overall prices = %+v", prices)
	}
	want.City = town
	if prices[1] != want {
		t.Fatalf("local prices = %+v", prices[1])
	}
	for i := range 10 {
		car := provisionTestCar(t, db, int64(1000+i))
		join(car, variant, "")
		confirmClubPrice(t, car, "labor", visitDay, PriceBreakdown{"engine_oil", 230_000, 0, true})
		prices = read()
		if i == 8 && len(prices) != 2 {
			t.Fatalf("labor-only and parts-included visits mixed: %+v", prices)
		}
	}
	if len(prices) != 3 || prices[0].WithMaterials || prices[0].City != "" || prices[0].Materials != (ClubRange{}) ||
		prices[0].Labor != prices[0].Total || prices[0].Total.MedianKopecks != 230_000 {
		t.Fatalf("labor-only group = %+v", prices)
	}
	for i := range 10 {
		car := provisionTestCar(t, db, int64(1100+i))
		join(car, variant, "Уфа")
		confirmClubPrice(t, car, "extra", visitDay, PriceBreakdown{"engine_oil", 190_000, 310_000, true})
		prices = read()
		if i < 9 && (len(prices) != 2 || prices[1].City != "" || prices[1].Owners != 10) {
			t.Fatalf("city comparison revealed small remainder: %+v", prices)
		}
	}
	if len(prices) != 3 || prices[1].Owners != 20 || prices[2] != want {
		t.Fatalf("ten unpublished owners should restore local prices: %+v", prices)
	}
	if err := owner.LeaveBMWClub(ctx); err != nil {
		t.Fatal(err)
	}
	if got := read(); len(got) > 0 {
		t.Fatalf("prices after opting out: %+v", got)
	}
}

func TestBMWClubPriceWithdrawalIsPermanent(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	consent := BMWClubConsent{true, "G28/320LI/B48", "Казань"}
	join := func(c BMWClubConsent) {
		t.Helper()
		if err := car.JoinBMWClub(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	join(consent)
	price := PriceBreakdown{"front_pads", 200_000, 350_000, true}
	for _, event := range []string{"leave", "city", "variant", "vin", "amount", "date", "delete log", "delete payment"} {
		visit := confirmClubPrice(t, car, event, visitDay, price)
		id := visit.LogIDs[0]
		join(consent)
		check := func(expected PriceBreakdown) {
			t.Helper()
			order, err := car.WorkOrder(ctx, visit.ExpenseID)
			if err != nil || order.PriceBreakdowns[id] != expected {
				t.Fatalf("%s: order = %+v, %v", event, order, err)
			}
		}
		check(price)
		switch event {
		case "leave":
			if err := car.LeaveBMWClub(ctx); err != nil {
				t.Fatal(err)
			}
		case "city":
			join(BMWClubConsent{true, consent.Variant, "Уфа"})
		case "variant":
			join(BMWClubConsent{true, "G28/325LI/B48", consent.City})
		case "vin":
			migrationExec(t, db, "UPDATE cars SET vin = 'new' WHERE id = ?", car.scope.CarID)
		case "amount", "date":
			if _, err := car.UpdateExpense(ctx, visit.ExpenseID, func(e *domain.Expense) error {
				if event == "date" {
					e.Date = "2026-09-11"
				} else {
					e.Amount++
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		case "delete log":
			if _, err := car.DeleteServiceLogWithAttachments(ctx, id); err != nil {
				t.Fatal(err)
			}
			check(PriceBreakdown{})
			continue
		case "delete payment":
			if _, err := car.DeleteExpenseWithAttachments(ctx, visit.ExpenseID); err != nil {
				t.Fatal(err)
			}
			if _, err := car.WorkOrder(ctx, visit.ExpenseID); !errors.Is(err, ErrNotFound) {
				t.Fatalf("deleted order = %v", err)
			}
			continue
		}
		join(consent)
		private := price
		private.Share = false
		check(private)
	}
	if count := migrationValue[int](t, db, "SELECT count(*) FROM work_order_prices WHERE shared_car_id IS NOT NULL"); count != 0 {
		t.Fatalf("restored %d revoked prices", count)
	}
	assertMigrationForeignKeys(t, db)
}

func TestBMWClubDiscPairsAndCoolant(t *testing.T) {
	t.Parallel()
	db, viewer, ctx := setupIntakeTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	consent := BMWClubConsent{true, "G30/520I/B48", "Казань"}
	enroll := func(car *CarStore, c BMWClubConsent) {
		t.Helper()
		if err := car.JoinBMWClub(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	read := func() []ClubPrice {
		t.Helper()
		report, err := viewer.BMWClub(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		return report.Prices
	}
	expectHidden := func() {
		t.Helper()
		if prices := read(); len(prices) != 0 {
			t.Fatalf("published a small group: %+v", prices)
		}
	}
	enroll(viewer, consent)
	// Enough enrolled cars to run all metrics, but only one payer.
	var cars []*CarStore
	for i := range 10 {
		car := provisionTestCar(t, db, int64(1200+i))
		enroll(car, consent)
		cars = append(cars, car)
	}
	for i := range 10 {
		confirmClubPrice(t, cars[0], fmt.Sprintf("repeat-%d", i), "2025-12-01",
			PriceBreakdown{"front_discs", 100_000, 900_000, true})
	}
	expectHidden()
	other := provisionTestCar(t, db, 1300)
	enroll(other, BMWClubConsent{true, "G30/530I/B46", consent.City})
	front := PriceBreakdown{"front_discs", 100_000, 900_000, true}
	confirmClubPrice(t, other, "different-variant", visitDay, front)
	confirmClubPrice(t, viewer, "previous-year", "2025-11-30", front)
	confirmClubPrice(t, viewer, "current-month", "2026-12-01", front)
	confirmClubPrice(t, viewer, "labor-only", visitDay, PriceBreakdown{"front_discs", 100_000, 0, true})
	confirmClubPrice(t, viewer, "private", visitDay, PriceBreakdown{"front_discs", 100_000, 900_000, false})
	for i, car := range cars {
		// Different ranks for labor, materials and total. Summing medians
		// would give 63 500 ₽ instead of the known total median of 67 500 ₽.
		labor := int64(1_000_000)
		if i >= 6 {
			labor = 2_000_000
		}
		total := int64(6_300_000 + i*100_000)
		confirmClubPrice(t, car, "front", "2026-11-30", PriceBreakdown{"front_discs", labor, total - labor, true})
		confirmClubPrice(t, car, "rear", visitDay, PriceBreakdown{"rear_discs", 500_000, 0, true})
		confirmClubPrice(t, car, "coolant", visitDay, PriceBreakdown{"coolant", 200_000, 300_000, true})
		if i == 8 {
			expectHidden()
		}
	}
	prices := read()
	if len(prices) != 6 {
		t.Fatalf("want three distinct city and overall distributions: %+v", prices)
	}
	for _, city := range []string{"", consent.City} {
		want := ClubPrice{
			Operation: "front_discs", City: city, WithMaterials: true, Owners: 10,
			Labor:     ClubRange{1_000_000, 1_000_000, 2_000_000},
			Materials: ClubRange{5_130_000, 5_350_000, 5_580_000},
			Total:     ClubRange{6_530_000, 6_750_000, 6_980_000},
		}
		if !slices.Contains(prices, want) {
			t.Fatalf("missing %+v in %+v", want, prices)
		}
		for _, op := range []string{"rear_discs", "coolant"} {
			if !slices.ContainsFunc(prices, func(p ClubPrice) bool {
				return p.Operation == op && p.City == city && p.WithMaterials == (op == "coolant") &&
					p.Owners == 10 && p.Total.MedianKopecks == 500_000
			}) {
				t.Fatalf("missing %s in %q: %+v", op, city, prices)
			}
		}
	}
	if err := cars[9].LeaveBMWClub(ctx); err != nil {
		t.Fatal(err)
	}
	expectHidden()
	enroll(cars[9], consent)
	expectHidden()
}

func TestClubPriceCityRemainderAcrossReportableCities(t *testing.T) {
	t.Parallel()
	for _, hidden := range []int{0, 1, 9, 10} {
		var sample []priceObservation
		for city, count := range map[string]int{"Казань": 12, "Уфа": 10, "": hidden} {
			for range count {
				sample = append(sample, priceObservation{city: city, labor: 100_000})
			}
		}
		report := BMWClubReport{City: "Казань"}
		report.addPrices("rear_discs", false, sample)
		want := 1
		if hidden == 0 || hidden >= 10 {
			want = 2
		}
		if len(report.Prices) != want || report.Prices[0].City != "" || report.Prices[0].Owners != (22+hidden)/10*10 {
			t.Fatalf("remainder %d: %+v", hidden, report.Prices)
		}
		if want == 2 && (report.Prices[1].City != report.City || report.Prices[1].Owners != 10) {
			t.Fatalf("unexpected local sample: %+v", report.Prices[1])
		}
	}
}
