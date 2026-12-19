package store

import (
	"reflect"
	"testing"

	"checkin/server/internal/domain"
)

func TestInspectionConcurrentRetries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 101)
	other, err := Open(ctx, migrationValue[string](t, db, "SELECT file FROM pragma_database_list WHERE name = 'main'"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { other.DB.Close() })
	template, _, err := first.CreateInspectionTemplate(ctx, domain.Checklist{Name: "Осмотр", Items: []string{"Диски", "Колодки"}}, "template")
	if err != nil {
		t.Fatal(err)
	}
	type result struct {
		report  domain.Inspection
		created bool
		err     error
	}
	failed := []int{1, 0}
	start := make(chan struct{})
	results := make(chan result, 2)
	for _, car := range []*CarStore{first, other.ForCar(first.scope)} {
		go func() {
			<-start
			report, created, err := car.CreateInspection(ctx, template, failed, "retry")
			results <- result{report, created, err}
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a.err != nil || b.err != nil || a.created == b.created || len(a.report.CreatedIssueIDs) != 2 || !reflect.DeepEqual(a.report, b.report) {
		t.Fatalf("retry results differ: %+v, %+v", a, b)
	}
}

func TestInspectionMigrationKeepsCreatedIssues(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 21)
	car := migrationCar(t, db, 101)
	if _, err := provider.UpTo(ctx, 22); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO car_issues (car_id, title, severity, status, reported_date, created_at, updated_at, inspection_item_key)
		VALUES (?1, 'Масло', 'medium', 'open', '2026-01-01', '', '', 'oil'),
		       (?1, 'Антифриз', 'medium', 'open', '2026-01-01', '', '', 'coolant');
		INSERT INTO inspections (car_id, source_template_id, inspection_date, report, idempotency_key)
		VALUES (?1, 1, '2026-01-01', '{}', 'run')`, car.scope.CarID)
	if _, err := provider.DownTo(ctx, 21); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	checkIssues := func() {
		t.Helper()
		if count := migrationValue[int](t, db, `SELECT count(*) FROM car_issues
			WHERE car_id = ? AND status = 'open' AND title IN ('Масло', 'Антифриз')`, car.scope.CarID); count != 2 {
			t.Fatalf("migration lost repair issues, got %d", count)
		}
	}
	checkIssues()
	if _, err := provider.UpTo(ctx, 22); err != nil {
		t.Fatal(err)
	}
	checkIssues()
	assertMigrationForeignKeys(t, db)
}

func TestInspectionRollbackIncludesCreatedIssues(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	ctx := t.Context()
	template, _, err := car.CreateInspectionTemplate(ctx, domain.Checklist{Name: "Уровни", Items: []string{"Масло", "Антифриз"}}, "levels")
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `CREATE TRIGGER fail_inspection BEFORE INSERT ON inspections
		BEGIN SELECT RAISE(ABORT, 'report failed'); END;`)
	if _, _, err = car.CreateInspection(ctx, template, []int{0, 1}, "run"); err == nil {
		t.Fatal("report insertion should have failed")
	}
	issues, err := car.Issues(ctx, "all")
	if err != nil || len(issues) != 0 {
		t.Fatalf("failed report left repair tasks: %+v, err=%v", issues, err)
	}
	migrationExec(t, db, "DROP TRIGGER fail_inspection")
	report, created, err := car.CreateInspection(ctx, template, []int{0, 1}, "run")
	if err != nil || !created || len(report.CreatedIssueIDs) != 2 {
		t.Fatalf("retry failed: %+v, created=%v, err=%v", report, created, err)
	}
	if count := migrationValue[int](t, db, "SELECT count(*) FROM car_issues"); count != 2 {
		t.Fatalf("retry created %d repair issues", count)
	}
}
