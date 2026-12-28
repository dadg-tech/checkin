package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestRecommendationsStateAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	now := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)

	if _, err := car.DB.ExecContext(ctx, "UPDATE cars SET odometer_km = 9000, odometer_updated_at = '2027-01-15' WHERE id = ?", car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	overdue, soon := "2027-02-20", "2027-03-10"
	expected := domain.Kopecks(850000)
	overdueID := insertPlanItem(t, car, "Масло", &overdue, nil, &expected)
	soonID := insertPlanItem(t, car, "Фильтр", &soon, nil, nil)
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Альфа", PolicyNumber: "AAA", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-03-18", EndDate: "2027-03-18",
	}); err != nil {
		t.Fatal(err)
	}
	logID := insertLinkedLog(t, car, nil, "2026-06-01", nil)
	if _, err := car.DB.ExecContext(ctx, `INSERT INTO warranties (car_id, id, service_log_id, title, start_date, months)
		VALUES (?, '11111111-1111-4111-8111-111111111111', ?, 'Турбина', '2026-03-10', 12)`,
		car.scope.CarID, logID); err != nil {
		t.Fatal(err)
	}
	if _, err := car.DB.ExecContext(ctx, "UPDATE tire_sets SET model = 'Pilot' WHERE car_id = ? AND season = 'summer'", car.scope.CarID); err != nil {
		t.Fatal(err)
	}

	list, err := car.Recommendations(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 6 || list.CarName == "" || list.Currency != "RUB" || list.LastNotifiedAt != 0 {
		t.Fatalf("list = %+v", list)
	}
	kinds := map[domain.RecommendationKind]int{}
	var overdueKey, soonKey string
	for _, rec := range list.Items {
		kinds[rec.Kind]++
		if rec.TargetType == "maintenance" && rec.TargetID == overdueID {
			overdueKey = rec.Key
		}
		if rec.TargetType == "maintenance" && rec.TargetID == soonID {
			soonKey = rec.Key
		}
	}
	if kinds[domain.RecommendationOverdue] != 1 || kinds[domain.RecommendationUpcoming] != 1 ||
		kinds[domain.RecommendationStaleMileage] != 1 || kinds[domain.RecommendationSeasonal] != 1 ||
		kinds[domain.RecommendationInsurance] != 1 || kinds[domain.RecommendationWarranty] != 1 {
		t.Fatalf("kinds = %+v", kinds)
	}
	if overdueKey == "" || soonKey == "" {
		t.Fatalf("missing maintenance keys in %+v", list.Items)
	}
	if err := car.ActRecommendation(ctx, "missing", domain.RecommendationActionDone, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown key error = %v", err)
	}
	if err := car.ActRecommendation(ctx, overdueKey, domain.RecommendationAction("bogus"), now); err == nil {
		t.Fatal("invalid action accepted")
	}

	if err := car.ActRecommendation(ctx, overdueKey, domain.RecommendationActionDone, now); err != nil {
		t.Fatal(err)
	}
	list, err = car.Recommendations(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range list.Items {
		if rec.Key == overdueKey {
			t.Fatal("done recommendation remained visible")
		}
	}
	// Another car cannot mutate the first car's recommendation key.
	if err := other.ActRecommendation(ctx, soonKey, domain.RecommendationActionDismiss, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign recommendation action = %v", err)
	}
	if err := car.ActRecommendation(ctx, soonKey, domain.RecommendationActionSnooze, now); err != nil {
		t.Fatal(err)
	}
	list, err = car.Recommendations(ctx, now.Add(6*24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range list.Items {
		if rec.Key == soonKey {
			t.Fatal("snoozed recommendation visible before deadline")
		}
	}
	list, err = car.Recommendations(ctx, now.Add(7*24*time.Hour+time.Second))
	if err != nil {
		t.Fatal(err)
	}
	foundWithSnooze := false
	for _, rec := range list.Items {
		if rec.Key == soonKey {
			foundWithSnooze = true
			if rec.SnoozedUntil == 0 {
				t.Fatal("snooze deadline was not preserved")
			}
		}
	}
	if !foundWithSnooze {
		t.Fatal("snoozed recommendation did not return after its deadline")
	}
	if err := car.ActRecommendation(ctx, soonKey, domain.RecommendationActionDismiss, now); err != nil {
		t.Fatal(err)
	}
	list, err = car.Recommendations(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range list.Items {
		if rec.Key == soonKey {
			t.Fatal("dismissed recommendation visible")
		}
	}

	keys := []string{list.Items[0].Key}
	if err := car.MarkRecommendationsNotified(ctx, keys, now); err != nil {
		t.Fatal(err)
	}
	list, err = car.Recommendations(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if list.LastNotifiedAt != now.Unix() || len(keys[0]) == 0 {
		t.Fatalf("notified list = %+v", list)
	}
	if RecommendationNotificationDue(list, now.Add(6*24*time.Hour)) || !RecommendationNotificationDue(list, now.Add(7*24*time.Hour)) {
		t.Fatal("digest cooldown should be seven days")
	}
	if list.Items[0].NotifiedAt != now.Unix() || RecommendationRepeatDue(list.Items[0], now.Add(6*24*time.Hour)) || !RecommendationRepeatDue(list.Items[0], now.Add(7*24*time.Hour)) {
		t.Fatal("repeat cooldown should be seven days")
	}
}

func TestSnoozedRecommendationDeliveryAndSundayCooldown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := provisionTestCar(t, openStoreForCarTest(t), 303)
	now := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
	due := "2027-03-02"
	insertPlanItem(t, car, "Масло", &due, nil, nil)
	list, err := car.Recommendations(ctx, now)
	if err != nil || len(list.Items) != 1 {
		t.Fatalf("recommendations = %+v, %v", list, err)
	}
	key := list.Items[0].Key
	if err := car.ActRecommendation(ctx, key, domain.RecommendationActionSnooze, now); err != nil {
		t.Fatal(err)
	}
	afterDeadline := now.Add(7*24*time.Hour + time.Minute)
	list, err = car.Recommendations(ctx, afterDeadline)
	if err != nil || len(list.Items) != 1 {
		t.Fatalf("snoozed recommendation after deadline = %+v, %v", list, err)
	}
	// Delivery must record notified_at even though the row is still snoozed, or
	// the next Sunday run sees LastNotifiedAt=0 and repeats the same digest.
	if err := car.MarkRecommendationsNotified(ctx, []string{key}, afterDeadline); err != nil {
		t.Fatal(err)
	}
	list, err = car.Recommendations(ctx, afterDeadline)
	if err != nil || len(list.Items) != 1 {
		t.Fatalf("after notify = %+v, %v", list, err)
	}
	if list.Items[0].NotifiedAt != afterDeadline.Unix() || list.LastNotifiedAt != afterDeadline.Unix() {
		t.Fatalf("snoozed item notification was not recorded: item=%+v list=%+v", list.Items[0], list)
	}

	last := time.Date(2027, 3, 7, 10, 5, 0, 0, digestMoscow) // Sunday delivery completed after 10:00.
	nextSunday := time.Date(2027, 3, 14, 10, 0, 0, 0, digestMoscow)
	sent := domain.RecommendationList{LastNotifiedAt: last.Unix()}
	item := domain.Recommendation{NotifiedAt: last.Unix()}
	if !RecommendationNotificationDue(sent, nextSunday) || !RecommendationRepeatDue(item, nextSunday) {
		t.Fatal("next Sunday at 10:00 must be due after the previous Sunday 10:05 delivery")
	}
	if RecommendationNotificationDue(sent, last.Add(time.Hour)) || RecommendationRepeatDue(item, last.Add(time.Hour)) {
		t.Fatal("same-day delivery must stay within the cooldown")
	}
	if RecommendationNotificationDue(sent, time.Date(2027, 3, 13, 10, 0, 0, 0, digestMoscow)) {
		t.Fatal("Saturday is still inside the weekly cooldown")
	}
}

func TestRecommendationOdometerRecordsSkipMonthPrecision(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := provisionTestCar(t, openStoreForCarTest(t), 404)
	monthOdometer := int64(50000)
	addTestExpense(t, car, domain.Expense{
		Date: "2026-11-01", Category: domain.Fuel, Amount: 100000,
		OdometerKm: &monthOdometer, DatePrecision: domain.DateMonth, Source: domain.Manual, TankStatus: domain.TankFull,
	})
	addTestExpense(t, car, domain.Expense{
		Date: "2026-11-15", Category: domain.Fuel, Amount: 100000,
		Source: domain.Manual, TankStatus: domain.TankFull,
	})
	var derived int
	if err := car.DB.QueryRowContext(ctx, "SELECT count(*) FROM odometer_readings WHERE car_id = ? AND recorded_date = '2026-11-01'", car.scope.CarID).Scan(&derived); err != nil || derived != 1 {
		t.Fatalf("month-precision expense did not derive odometer row: count=%d err=%v", derived, err)
	}
	tx, err := car.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	records, err := recommendationOdometerRecords(ctx, tx, car.scope.CarID, "2026-12-17")
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 || records[0].Date != "2026-11-15" {
		t.Fatalf("odometer records included month-precision fuel: %+v", records)
	}
}
