package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestBMWClubForecast(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	const variant = "G28/320LI/B48"
	consent := BMWClubConsent{Consent: true, Variant: variant}
	mileage := BMWClubMileageConsent{Consent: true, Variant: variant}
	reader := provisionTestCar(t, db, 100)
	get := func() BMWClubReport {
		t.Helper()
		r, err := reader.BMWClub(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	enroll := func(car *CarStore, v string) {
		t.Helper()
		if err := car.JoinBMWClub(ctx, BMWClubConsent{Consent: true, Variant: v}); err != nil {
			t.Fatal(err)
		}
		if err := car.ShareClubIssueMileage(ctx, BMWClubMileageConsent{Consent: true, Variant: v}); err != nil {
			t.Fatal(err)
		}
	}
	issue := func(car *CarStore, user domain.UserID, zone string, km any, date string) {
		t.Helper()
		migrationExec(t, db, `INSERT INTO car_issues(car_id,title,severity,status,
			reported_date,reported_odometer_km,service_zones,created_by_user_id,created_at,updated_at)
			VALUES (?,'private text','medium','open',?,?,?,?,'','')`, car.scope.CarID, date, km, jsonIDList([]string{zone}), user)
	}
	setKm := func(km int) {
		t.Helper()
		migrationExec(t, db, "UPDATE cars SET odometer_km=? WHERE id=?", km, reader.scope.CarID)
	}
	if err := reader.ShareClubIssueMileage(ctx, mileage); !errors.Is(err, ErrNotFound) {
		t.Fatalf("shared without membership: %v", err)
	}
	if err := reader.JoinBMWClub(ctx, consent); err != nil {
		t.Fatal(err)
	}
	if r := get(); r.IssueForecast != nil || r.ShareIssueMileage {
		t.Fatalf("no odometer or extra consent: %+v", r)
	}
	setKm(84720)
	if bands := get().IssueForecast; len(bands) != 2 || bands[0].FromKm != 80000 ||
		bands[0].ToKm != 89999 || bands[1].FromKm != 90000 || bands[1].ToKm != 99999 || bands[1].StartsInKm != 5280 {
		t.Fatalf("bad ranges: %+v", bands)
	}
	var last *CarStore
	for n := range 11 {
		car := provisionTestCar(t, db, int64(n+200))
		enroll(car, variant)
		user := car.scope.UserID
		issue(car, user, "brakes", 89999, "2025-12-01")
		issue(car, user, "brakes", 98000, "2026-03-19")
		issue(car, user, "brakes", 80000, "2026-05-01")
		issue(car, user, "engine", 90000, "2026-11-30")
		issue(car, user, "front", 90000, "2026-12-01")
		issue(car, user, "rear", 90000, "2025-11-30")
		issue(car, user, "body", nil, "2026-10-10")
		issue(car, reader.scope.UserID, "electrical", 95000, "2026-09-10")
		issue(car, user, "wheels", 100000, "2026-09-10")
		if n == 8 {
			// A duplicate car for one contributing owner must not cross the threshold.
			id := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id,name,created_at,updated_at)
				VALUES (?,'BMW','','') RETURNING id`, user)
			second := db.ForCar(domain.CarScope{UserID: user, CarID: id})
			enroll(second, variant)
			issue(second, user, "engine", 92000, "2026-08-01")
			wrong := provisionTestCar(t, db, 300)
			enroll(wrong, "G28/325LI/B46")
			issue(wrong, wrong.scope.UserID, "brakes", 82000, "2026-08-01")
			for _, b := range get().IssueForecast {
				if len(b.Zones) != 0 {
					t.Fatalf("small band exposed: %+v", b)
				}
			}
		}
		last = car
	}
	r := get()
	bands := r.IssueForecast
	if r.ShareIssueMileage || len(bands[0].Zones) != 1 || bands[0].Zones[0] != (clubZone{"brakes", 10}) ||
		len(bands[1].Zones) != 1 || bands[1].Zones[0] != (clubZone{"engine", 10}) {
		t.Fatalf("issue bands: %+v", bands)
	}
	raw, err := json.Marshal(bands)
	if err != nil || strings.Contains(string(raw), "private") || strings.Contains(string(raw), "98000") {
		t.Fatalf("raw issues exposed: %s (%v)", raw, err)
	}
	if err := last.WithdrawClubIssueMileage(ctx); err != nil {
		t.Fatal(err)
	}
	// Ten owners still share a mileage. One unshared journal would be identifiable by subtraction.
	if r := get(); len(r.IssueForecast[0].Zones) != 0 || len(r.IssueForecast[1].Zones) != 0 || len(r.Issues) == 0 {
		t.Fatalf("small remainder leaked or general stats lost: %+v", r)
	}
	if err := last.LeaveBMWClub(ctx); err != nil {
		t.Fatal(err)
	}
	setKm(90000)
	if b := get().IssueForecast; len(b[0].Zones) != 1 || b[0].Zones[0].Zone != "engine" ||
		len(b[1].Zones) != 1 || b[1].Zones[0].Zone != "wheels" {
		t.Fatalf("odometer boundary: %+v", b)
	}
	setKm(9999999)
	if b := get().IssueForecast; len(b) != 1 || b[0].ToKm != 9999999 {
		t.Fatalf("end of supported range: %+v", b)
	}
}

func TestBMWClubMileageMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 52)
	car := migrationCar(t, db, 401)
	consent := BMWClubConsent{Consent: true, Variant: "G28/320LI/B48"}
	if err := car.JoinBMWClub(ctx, consent); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := provider.UpTo(ctx, 56); err != nil {
			t.Fatal(err)
		}
		if r, err := car.BMWClub(ctx, time.Now()); err != nil || r.ShareIssueMileage || r.Variant != consent.Variant {
			t.Fatalf("unexpected consent on upgrade: %+v %v", r, err)
		}
		if err := car.ShareClubIssueMileage(ctx, BMWClubMileageConsent{Consent: true, Variant: consent.Variant}); err != nil {
			t.Fatal(err)
		}
		consent.City = "Казань"
		if err := car.JoinBMWClub(ctx, consent); err != nil {
			t.Fatal(err)
		}
		if r, err := car.BMWClub(ctx, time.Now()); err != nil || r.ShareIssueMileage {
			t.Fatalf("new cohort inherited consent: %+v %v", r, err)
		}
		if _, err := provider.DownTo(ctx, 52); err != nil {
			t.Fatal(err)
		}
		consent.City = ""
		if err := car.JoinBMWClub(ctx, consent); err != nil {
			t.Fatal(err)
		}
		assertMigrationForeignKeys(t, db)
	}
}
