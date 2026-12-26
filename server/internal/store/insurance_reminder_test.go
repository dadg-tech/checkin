package store

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestInsuranceReminderScheduleAndRenewal(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	today := "2026-06-01"
	end := domain.AddCalendarDays(today, 40)
	policy, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Ингосстрах", PolicyNumber: "ОС-1", Kind: domain.InsuranceOSAGO,
		StartDate: "2025-06-01", EndDate: end,
	})
	if err != nil {
		t.Fatal(err)
	}
	var nextRun sql.NullInt64
	if err = car.DB.QueryRowContext(ctx, `SELECT next_run_at FROM reminder_schedule WHERE car_id = ?`, car.scope.CarID).Scan(&nextRun); err != nil {
		t.Fatal(err)
	}
	if !nextRun.Valid || nextRun.Int64 != 0 {
		t.Fatalf("insert did not wake the schedule: %+v", nextRun)
	}
	if _, err = car.DB.ExecContext(ctx, `UPDATE reminder_schedule SET next_run_at = 999999999 WHERE car_id = ?`, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpdateNotifications(ctx, car.scope.UserID, domain.NotificationSettingsPatch{WeeklyDigest: new(false)}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 6, 1, 15, 0, 0, 0, time.UTC)
	next, err := db.NextReminderRun(ctx, ReminderJob{Scope: car.scope}, now, time.Date(2026, 7, 1, 10, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	want := time.Date(2026, 6, 11, 0, 0, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next run = %s, want %s", next, want)
	}

	editorScope := car.scope
	editorScope.Role = string(domain.RoleEditor)
	editorScope.ActorID = 999
	editor := newCarStore(car.account, editorScope)
	if _, err = editor.RenewInsurancePolicy(ctx, policy.ID, policy.EndDate); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor renew = %v", err)
	}
	if _, err = other.RenewInsurancePolicy(ctx, policy.ID, policy.EndDate); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other car renew = %v", err)
	}
	current, err := car.InsurancePolicies(ctx)
	if err != nil || len(current) != 1 || current[0].EndDate != policy.EndDate {
		t.Fatalf("policy changed without the owner: %+v, %v", current, err)
	}
	renewed, err := car.RenewInsurancePolicy(ctx, policy.ID, policy.EndDate)
	if err != nil {
		t.Fatal(err)
	}
	if renewed.EndDate != domain.AddCalendarMonths(policy.EndDate, 12) || renewed.StartDate != policy.StartDate {
		t.Fatalf("renewed = %+v", renewed)
	}
	if _, err = car.RenewInsurancePolicy(ctx, policy.ID, policy.EndDate); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("stale renew = %v", err)
	}
	if err = car.DB.QueryRowContext(ctx, `SELECT next_run_at FROM reminder_schedule WHERE car_id = ?`, car.scope.CarID).Scan(&nextRun); err != nil {
		t.Fatal(err)
	}
	if !nextRun.Valid || nextRun.Int64 != 0 {
		t.Fatalf("renewal did not wake the schedule: %+v", nextRun)
	}
}
