package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestBMWClubCohortKey(t *testing.T) {
	t.Parallel()
	for variant, want := range map[string]string{
		"G30/530D/B57":        "G30/B57",
		"G30/540D XDRIVE/B57": "G30/B57",
		"F10/528I/N20":        "F10/N20",
		"I01/I3/eDrive":       "I01/eDrive",
		"G30/530D/UNKNOWN":    "G30/530D/UNKNOWN",
		"G30/530D/":           "G30/530D/",
	} {
		if got := clubCohortKey(variant); got != want {
			t.Errorf("cohort for %q = %q, want %q", variant, got, want)
		}
	}
}

func TestBMWClubConsentAndPrivacy(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	consent := BMWClubConsent{Consent: true, Variant: "G30/530D/B57", City: "Казань"}
	owner := provisionTestCar(t, db, 101)
	read := func() BMWClubReport {
		t.Helper()
		report, err := owner.BMWClub(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		if report.From != "2025-12-01" || report.To != "2026-11-30" {
			t.Fatalf("period = %s to %s", report.From, report.To)
		}
		return report
	}
	run := func(query string, args ...any) {
		t.Helper()
		if _, err := db.DB.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	populate := func(id domain.CarID, service bool) {
		t.Helper()
		// The current month and the preceding year's November are excluded.
		run(`INSERT INTO expenses(car_id,category,entry_date,amount_kopecks,liters_ml,odometer_km,created_at,updated_at)
            VALUES (?1,'fuel','2026-10-10',200000,40000,51000,'',''),
                   (?1,'fuel','2026-10-20',200000,40000,51500,'',''),
                   (?1,'wash','2025-12-01',200000,NULL,NULL,'',''),
                   (?1,'wash','2025-11-30',100000000,NULL,NULL,'',''),
                   (?1,'wash','2026-12-01',100000000,NULL,NULL,'','')`, id)
		if !service {
			return
		}
		run(`INSERT INTO expenses(car_id,category,entry_date,amount_kopecks,created_at,updated_at)
            VALUES (?1,'service','2026-10-10',320000,'',''), (?1,'service','2026-10-10',80000,'','')`, id)
		run(`INSERT INTO car_issues(car_id,title,severity,status,reported_date,service_zones,created_at,updated_at)
            VALUES (?1,'private issue','low','open','2026-11-30','["front"]','','')`, id)
		run(`INSERT INTO service_logs(car_id,kind,title,odometer_km,done_date,service_zones,created_at,updated_at)
            VALUES (?1,'repair','private service',59500,'2026-11-30','["brakes"]','',''),
                   (?1,'repair','second repair',42000,'2026-04-30','["brakes"]','','')`, id)
		run(`INSERT INTO installed_parts(car_id,id,service_log_id,zone,name,name_key,sku,purchase_url)
            SELECT car_id,id,id,'brakes','Колодки private text','колодки','ATE-secret','https://private.com'
            FROM service_logs WHERE car_id=?`, id)
	}
	if r := read(); r.Variant != "" || r.Monthly != nil {
		t.Fatal("default consent")
	}
	enlist := func(car *CarStore, c BMWClubConsent) {
		t.Helper()
		if err := car.JoinBMWClub(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	for _, bad := range []BMWClubConsent{{Consent: false, Variant: consent.Variant}, {Consent: true, Variant: "VIN"}, {Consent: true, Variant: consent.Variant, City: "ул. Садовая"}} {
		if err := owner.JoinBMWClub(ctx, bad); err == nil {
			t.Fatalf("accepted consent %+v", bad)
		}
	}
	enlist(owner, consent)
	enlist(owner, consent)
	populate(owner.scope.CarID, true)
	// An additional car cannot move its owner over a privacy threshold.
	run(`INSERT INTO cars(user_id,name,created_at,updated_at) VALUES (?,'BMW','','')`, owner.scope.UserID)
	var id domain.CarID
	if err := db.DB.QueryRowContext(ctx, `SELECT MAX(id) FROM cars WHERE user_id=?`, owner.scope.UserID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	enlist(db.ForCar(domain.CarScope{UserID: owner.scope.UserID, CarID: id}), consent)
	populate(id, true)
	for i := int64(102); i <= 109; i++ {
		car := provisionTestCar(t, db, i)
		trim := consent
		if i%2 == 0 {
			trim.Variant = "G30/540D XDRIVE/B57"
		}
		enlist(car, trim)
		populate(car.scope.CarID, true)
	}
	other := provisionTestCar(t, db, 110)
	populate(other.scope.CarID, true)
	if r := read(); r.Monthly != nil || len(r.Repairs) > 0 {
		t.Fatal("opted-out car or duplicate owner contributed")
	}
	different := consent
	for _, variant := range []string{"G30/530I/B48", "G31/530D/B57", "G30/530D/UNKNOWN"} {
		different.Variant = variant
		enlist(other, different)
		if r := read(); r.Monthly != nil {
			t.Fatalf("different chassis or engine was counted: %s", variant)
		}
	}
	tenth := provisionTestCar(t, db, 111)
	populate(tenth.scope.CarID, false)
	enlist(tenth, consent)
	if r := read(); r.Monthly == nil || r.Monthly.Value != 480000 || r.Monthly.Owners != 10 ||
		r.Service != nil || r.Local != nil || len(r.Issues) > 0 || len(r.Parts) > 0 || len(r.Repairs) > 0 {
		t.Fatalf("per-metric suppression = %+v", r)
	}
	enlist(other, consent)
	r := read()
	if r.Monthly == nil || *r.Monthly != (clubMean{10, 480000}) || r.Fuel == nil || *r.Fuel != (clubMean{10, 80}) ||
		r.Service == nil || *r.Service != (clubMean{10, 400000}) || r.Local == nil || *r.Local != *r.Service {
		t.Fatalf("bad aggregate %+v", r)
	}
	if len(r.Repairs) != 1 || r.Repairs[0] != (clubZone{"brakes", 10}) || len(r.Issues) != 1 || r.Issues[0] != (clubZone{"front", 10}) {
		t.Fatalf("zones = %+v", r)
	}
	if len(r.Parts) != 1 || r.Parts[0].InstallationKm == nil || r.Parts[0].InstallationKm.Value != 60000 || len(r.Parts[0].Brands) != 1 || r.Parts[0].Brands[0] != (clubBrand{"ATE", 10}) {
		t.Fatalf("parts=%+v", r.Parts)
	}
	b, err := json.Marshal(r)
	if err != nil || strings.Contains(string(b), "private") || strings.Contains(string(b), "secret") {
		t.Fatalf("unsafe output %s (%v)", b, err)
	}
	run(`UPDATE installed_parts SET sku='VARTA' WHERE car_id=?`, other.scope.CarID)
	if r := read(); len(r.Parts) != 1 || len(r.Parts[0].Brands) != 0 {
		t.Fatalf("brand not suppressed: %+v", r.Parts)
	}
	run(`UPDATE installed_parts SET sku='ATE-secret', manufacturer='VARTA' WHERE car_id=?`, other.scope.CarID)
	if r := read(); len(r.Parts) != 1 || len(r.Parts[0].Brands) != 0 {
		t.Fatalf("same SKU from a different manufacturer counted as ATE: %+v", r.Parts)
	}
	for range 2 {
		if err = other.LeaveBMWClub(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if r := read(); r.Service != nil || r.Local != nil {
		t.Fatal("withdrawal failed")
	}
	run(`UPDATE cars SET archived_at='2026-12-12' WHERE id=?`, tenth.scope.CarID)
	if err = tenth.JoinBMWClub(ctx, consent); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived consent %v", err)
	}
	run(`UPDATE cars SET archived_at=NULL WHERE id=?`, tenth.scope.CarID)
	if r := read(); r.Monthly != nil {
		t.Fatal("restoring from archive restored consent")
	}
	run(`UPDATE cars SET vin='new' WHERE id=?`, owner.scope.CarID)
	if r := read(); r.Variant != "" {
		t.Fatal("changed VIN kept consent")
	}
}

func TestBMWClubCitySuppressesSmallComplements(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	var owner, moscow *CarStore
	for i := range 30 {
		car := provisionTestCar(t, db, int64(200+i))
		if i == 0 {
			owner = car
		}
		city, amount := "Казань", 400000
		switch {
		case i == 20:
			city, amount = "", 900000
		case i > 20:
			city, amount = "Уфа", 700000
		case i >= 10:
			city, amount = "Москва", 600000
			moscow = car
		}
		if err := car.JoinBMWClub(ctx, BMWClubConsent{true, "E82/1 M COUPÉ/N54", city}); err != nil {
			t.Fatal(err)
		}
		if _, err := db.DB.ExecContext(ctx, `INSERT INTO expenses(car_id,category,entry_date,amount_kopecks,created_at,updated_at)
             VALUES (?,'service','2026-09-11',?,'','')`, car.scope.CarID, amount); err != nil {
			t.Fatal(err)
		}
		report, err := owner.BMWClub(ctx, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case i < 9 || (i >= 10 && i < 19):
			if report.Local != nil {
				t.Fatalf("city comparison published for %d owners", i+1)
			}
		case i >= 20 && i < 29:
			// Two publishable cities, plus 1–9 owners spread across
			// an omitted city and a group too small to report.
			second, err := moscow.BMWClub(ctx, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
			if err != nil {
				t.Fatal(err)
			}
			if report.Service == nil || second.Service == nil || report.Local != nil || second.Local != nil {
				t.Fatalf("small remainder of %d exposed: Kazan=%+v Moscow=%+v", i-19, report.Local, second.Local)
			}
		case i == 29:
			if report.Local == nil || *report.Local != (clubMean{10, 400000}) {
				t.Fatalf("ten unpublished owners should be sufficient: %+v", report.Local)
			}
		case i == 19:
			if report.Local == nil || *report.Local != (clubMean{10, 400000}) || report.Service == nil || *report.Service != (clubMean{20, 500000}) {
				t.Fatalf("city=%+v total=%+v", report.Local, report.Service)
			}
		}
	}
}

func TestOwnershipUpgradeKeepsPreviousWorkPrivate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 38)
	car := migrationCar(t, db, 101)
	workID := migrationValue[int64](t, db, `INSERT INTO service_logs(car_id, kind, title, done_date, created_at, updated_at)
		VALUES (?, 'repair', 'Замена колодок', '2026-02-01', '2026-02-01', '2026-02-01') RETURNING id`, car.scope.CarID)
	for i := 0; i < 2; i++ {
		if _, err := provider.UpTo(ctx, 40); err != nil {
			t.Fatal(err)
		}
		report, err := car.BMWClub(ctx, time.Now())
		if err != nil || report.Variant != "" {
			t.Fatalf("unexpected consent on upgrade: %+v, %v", report, err)
		}
		if count := migrationValue[int](t, db, `SELECT count(*) FROM service_logs
			WHERE car_id = ? AND kind IN ('service', 'repair')`, car.scope.CarID); count != 1 {
			t.Fatalf("existing service history after upgrade: %d works", count)
		}
		if title := migrationValue[string](t, db, "SELECT title FROM service_logs WHERE car_id = ? AND id = ?", car.scope.CarID, workID); title != "Замена колодок" {
			t.Fatalf("existing work changed on upgrade: %q", title)
		}
		// Seed the v40 shape before the additional columns in v53.
		migrationExec(t, db, `INSERT INTO installed_parts(car_id,id,service_log_id,zone,name,name_key,sku)
			VALUES (?, ?, ?, 'brakes', 'Передние колодки', 'передние колодки', 'ATE 123')`,
			car.scope.CarID, newRecordUUID(), workID)
		if err := car.JoinBMWClub(ctx, BMWClubConsent{Consent: true, Variant: "G28/320LI/B48"}); err != nil {
			t.Fatal(err)
		}
		assertMigrationForeignKeys(t, db)
		if _, err := provider.DownTo(ctx, 38); err != nil {
			t.Fatal(err)
		}
		if title := migrationValue[string](t, db, "SELECT title FROM service_logs WHERE car_id = ? AND id = ?", car.scope.CarID, workID); title != "Замена колодок" {
			t.Fatalf("existing work changed on rollback: %q", title)
		}
		assertMigrationForeignKeys(t, db)
	}
}

func TestBMWClubAnnualNeedsCompleteRubleLedgers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	var owner *CarStore
	for i := range 11 {
		car := provisionTestCar(t, db, int64(2500+i))
		if i == 0 {
			owner = car
		}
		if err := car.JoinBMWClub(ctx, BMWClubConsent{Consent: true, Variant: "G30/530D/B57"}); err != nil {
			t.Fatal(err)
		}
		for month := range 12 {
			currency := "RUB"
			if i == 9 && month == 11 {
				currency = "USD"
			}
			if i == 10 && month == 11 {
				break
			}
			date := now.AddDate(0, -month-1, 0).Format(time.DateOnly)
			if _, err := db.DB.ExecContext(ctx, `INSERT INTO expenses(car_id,category,entry_date,amount_kopecks,ledger_currency,created_at,updated_at)
				VALUES (?,'wash',?,100000,?,'','')`, car.scope.CarID, date, currency); err != nil {
				t.Fatal(err)
			}
		}
		if i < 9 {
			continue
		}
		assertAnnual := func(expected bool) {
			t.Helper()
			r, err := owner.BMWClub(ctx, now)
			if err != nil {
				t.Fatal(err)
			}
			if expected {
				if r.Annual == nil || *r.Annual != (clubMean{10, 1200000}) {
					t.Fatalf("annual = %+v", r.Annual)
				}
			} else if r.Annual != nil {
				t.Fatalf("sparse group: %+v", r.Annual)
			}
		}
		assertAnnual(false)
		if i == 9 {
			if _, err := db.DB.ExecContext(ctx, "UPDATE expenses SET ledger_currency='RUB' WHERE car_id=?", car.scope.CarID); err != nil {
				t.Fatal(err)
			}
			assertAnnual(true)
		}
	}
}
