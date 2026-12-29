package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMonthlyReportMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 17)
	migrationExec(t, db, `
		INSERT INTO users (telegram_id, created_at, updated_at, notify_due_soon, notify_overdue)
		VALUES (1002, '2028-02-01', '2028-02-01', 0, 0);
		INSERT INTO cars (user_id, name, created_at, updated_at)
		SELECT id, 'Тихий гараж', '2028-02-01', '2028-02-01' FROM users WHERE telegram_id = 1002`)
	if _, err := provider.UpTo(ctx, 18); err != nil {
		t.Fatal(err)
	}
	checkMuted := func() {
		t.Helper()
		if enabled := migrationValue[bool](t, db, "SELECT notify_monthly_report FROM users WHERE telegram_id = 1002"); enabled {
			t.Fatal("migration enabled reports for a muted account")
		}
	}
	checkMuted()
	car := migrationCar(t, db, 1001)
	if enabled := migrationValue[bool](t, db, "SELECT notify_monthly_report FROM users WHERE telegram_id = 1001"); !enabled {
		t.Fatal("monthly reports default to disabled")
	}
	migrationExec(t, db, `INSERT INTO monthly_report_deliveries (car_id, report_month, claimed_at)
		VALUES (?, '2028-02', 1)`, car.scope.CarID)
	if _, err := provider.DownTo(ctx, 17); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 18); err != nil {
		t.Fatal(err)
	}
	checkMuted()
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM monthly_report_deliveries"); count != 0 {
		t.Fatalf("re-upgrade restored %d deliveries", count)
	}
	assertMigrationForeignKeys(t, db)
}

func TestMonthlyReportClaimRecovery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	if _, err := db.UpdateNotifications(ctx, car.scope.UserID, domain.NotificationSettingsPatch{MonthlyReport: new(true)}); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `UPDATE users SET notify_due_soon = 0, notify_overdue = 0, notify_monthly_report = 0
		WHERE id = ?`, other.scope.UserID)
	due, expired := "2028-03-15", "2028-03-01"
	item := insertPlanItem(t, car, "Масло", &due, nil, nil)
	last := domain.Kopecks(135050)
	insertLinkedLog(t, car, &item, "2028-02-10", &last)
	insertPlanItem(t, car, "Старое дело", &expired, nil, &last)
	insertPlanItem(t, other, "Без уведомлений", &due, nil, &last)
	now := time.Date(2028, 3, 2, 11, 0, 0, 0, time.UTC)
	if r, err := other.ClaimMonthlyReport(ctx, now); err != nil || r != nil {
		t.Fatalf("muted account after migration = %+v, %v", r, err)
	}
	foreign := db.ForCar(domain.CarScope{UserID: other.scope.UserID, CarID: car.scope.CarID})
	if r, err := foreign.ClaimMonthlyReport(ctx, now); err != nil || r != nil {
		t.Fatalf("foreign report = %+v, %v", r, err)
	}
	first, err := car.ClaimMonthlyReport(ctx, now)
	if err != nil || first == nil || first.TelegramID != 1001 || len(first.Forecast.Entries) != 2 ||
		first.Forecast.TotalKopecks.String() != "270100" || first.Forecast.MonthlyReserveKopecks.String() != "90034" ||
		first.Forecast.Entries[0].Reason != "overdue" || first.Forecast.Entries[1].Title != "Масло" ||
		first.Forecast.Entries[1].Source != "history" {
		t.Fatalf("report after migration = %+v, %v", first, err)
	}
	if r, err := car.ClaimMonthlyReport(ctx, now.Add(10*time.Second)); err != nil || r != nil {
		t.Fatalf("concurrent claim = %+v, %v", r, err)
	}
	retry, err := car.ClaimMonthlyReport(ctx, now.Add(time.Hour))
	if err != nil || retry == nil {
		t.Fatalf("reclaim after interrupted send = %+v, %v", retry, err)
	}
	if err := car.FinishMonthlyReport(ctx, first, nil); err != nil {
		t.Fatal(err)
	}
	id := int64(321)
	if err := car.FinishMonthlyReport(ctx, retry, &id); err != nil {
		t.Fatal(err)
	}
	if r, err := car.ClaimMonthlyReport(ctx, now.Add(2*time.Hour)); err != nil || r != nil {
		t.Fatalf("already delivered = %+v, %v", r, err)
	}
	if err := db.ArchiveCar(ctx, car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DeleteCar(ctx, car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM monthly_report_deliveries"); n != 0 {
		t.Fatalf("deliveries left after car deletion = %d", n)
	}
}
