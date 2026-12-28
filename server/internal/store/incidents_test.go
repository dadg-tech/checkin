package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestIncidentCaseLifecycleAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 301)
	other := provisionTestCar(t, db, 302)
	carID := owner.scope.CarID
	policyID := migrationValue[int64](t, db, `
		INSERT INTO insurance_policies(car_id, company, policy_number, kind, start_date, end_date, notes, created_at, updated_at)
		VALUES (?, 'Альфа', 'POL-1', 'kasko', '2026-01-01', '2026-12-31', 'private policy note', '', '')
		RETURNING id`, carID)
	expenseID := migrationValue[int64](t, db, `
		INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
		VALUES (?, '2026-11-20', 'service', 150000, 'private expense note', '', '') RETURNING id`, carID)
	logID := migrationValue[int64](t, db, `
		INSERT INTO service_logs(car_id, kind, title, done_date, odometer_km, amount_kopecks, created_at, updated_at)
		VALUES (?, 'repair', 'Ремонт двери', '2026-11-21', 50000, 120000, '', '') RETURNING id`, carID)
	migrationExec(t, db, `
		INSERT INTO car_notes(car_id, kind, body, created_at)
		VALUES (?, 'note', 'very private car note', '')`, carID)
	otherPolicy := migrationValue[int64](t, db, `
		INSERT INTO insurance_policies(car_id, company, policy_number, kind, start_date, end_date, created_at, updated_at)
		VALUES (?, 'Другая', 'POL-2', 'osago', '2026-01-01', '2026-12-31', '', '') RETURNING id`, other.scope.CarID)

	damage, payout := int64(200000), int64(150000)
	input := domain.IncidentCaseInput{
		IncidentDate: "2026-12-01", IncidentType: domain.IncidentAccident, Title: "ДТП",
		LocationNote: "Казань, перекрёсток", InsurancePolicyID: &policyID, ClaimNumber: "CL-1",
		ClaimStatus: domain.ClaimReported, EstimatedDamageMinor: &damage, PayoutMinor: &payout,
		Checklist: []domain.IncidentChecklistItem{{Key: "safety", Done: true}},
		Notes:     "note", LinkedExpenseID: &expenseID, LinkedServiceLogID: &logID,
	}
	created, err := owner.CreateIncidentCase(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if created.ID == 0 || created.CarID != int64(carID) || created.UserID != int64(owner.scope.UserID) ||
		created.ClaimStatus != domain.ClaimReported || len(created.Checklist) != len(domain.EmergencyChecklist(domain.IncidentAccident)) ||
		!created.Checklist[0].Done {
		t.Fatalf("created = %+v", created)
	}
	list, err := owner.IncidentCases(ctx)
	if err != nil || len(list) != 1 || list[0].ID != created.ID {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if _, err = other.IncidentCase(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car read = %v", err)
	}

	update := input
	update.Title = "ДТП уточнено"
	update.ClaimStatus = domain.ClaimPaid
	update.Checklist = []domain.IncidentChecklistItem{{Key: "safety", Done: true}, {Key: "scene", Done: true}}
	updated, err := owner.UpdateIncidentCase(ctx, created.ID, update)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Title != "ДТП уточнено" || updated.ClaimStatus != domain.ClaimPaid || !updated.Checklist[1].Done ||
		updated.CreatedAt != created.CreatedAt {
		t.Fatalf("updated = %+v", updated)
	}

	file, err := owner.AddIncidentCaseFile(ctx, created.ID, domain.IncidentCaseFile{
		FilePath: "users/1/cars/1/attachments/incident.pdf", OriginalName: "act.pdf", MimeType: "application/pdf", SizeBytes: 42,
	})
	if err != nil || file.ID == 0 || file.CaseID != created.ID {
		t.Fatalf("file = %+v, %v", file, err)
	}
	if _, err = other.IncidentCaseFile(ctx, created.ID, file.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car file read = %v", err)
	}
	if _, err = other.AddIncidentCaseFile(ctx, created.ID, domain.IncidentCaseFile{FilePath: "x"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car file add = %v", err)
	}
	files, err := owner.IncidentCaseFiles(ctx, created.ID)
	if err != nil || len(files) != 1 || files[0].OriginalName != "act.pdf" {
		t.Fatalf("files = %+v, %v", files, err)
	}
	dossier, err := owner.IncidentDossier(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if dossier.Policy == nil || dossier.Policy.PolicyNumber != "POL-1" || dossier.LinkedExpense == nil ||
		dossier.LinkedExpense.AmountKopecks != 150000 || dossier.LinkedService == nil ||
		dossier.LinkedService.Title != "Ремонт двери" || len(dossier.Files) != 1 ||
		dossier.ChecklistProgress.Done != 2 || dossier.ChecklistProgress.Total != len(domain.EmergencyChecklist(domain.IncidentAccident)) {
		t.Fatalf("dossier = %+v", dossier)
	}
	encoded, err := json.Marshal(dossier)
	if err != nil || strings.Contains(string(encoded), "private policy note") || strings.Contains(string(encoded), "private expense note") ||
		strings.Contains(string(encoded), "very private car note") {
		t.Fatalf("dossier leaked private notes: %s (%v)", encoded, err)
	}

	path, err := owner.DeleteIncidentCaseFile(ctx, created.ID, file.ID)
	if err != nil || path == "" {
		t.Fatalf("delete file = %q, %v", path, err)
	}
	if _, err = owner.IncidentCaseFile(ctx, created.ID, file.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("file after delete = %v", err)
	}

	migrationExec(t, db, "UPDATE cars SET archived_at = '2026-12-02' WHERE id = ?", carID)
	if _, err = owner.CreateIncidentCase(ctx, input); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived incident create = %v", err)
	}
	if _, err = owner.UpdateIncidentCase(ctx, created.ID, update); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived incident update = %v", err)
	}
	if _, err = owner.AddIncidentCaseFile(ctx, created.ID, domain.IncidentCaseFile{
		FilePath: "users/1/cars/1/attachments/archived.pdf", OriginalName: "archived.pdf", MimeType: "application/pdf", SizeBytes: 10,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived incident upload = %v", err)
	}
	migrationExec(t, db, "UPDATE cars SET archived_at = NULL WHERE id = ?", carID)

	_, err = owner.AddIncidentCaseFile(ctx, created.ID, domain.IncidentCaseFile{
		FilePath: "users/1/cars/1/attachments/incident2.pdf", OriginalName: "act2.pdf", MimeType: "application/pdf", SizeBytes: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	paths, err := owner.DeleteIncidentCase(ctx, created.ID)
	if err != nil || len(paths) != 1 || paths[0] == "" {
		t.Fatalf("delete case paths = %v, %v", paths, err)
	}
	if _, err = owner.IncidentCase(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("case after delete = %v", err)
	}

	bad := domain.IncidentCaseInput{IncidentDate: "2026-12-01", IncidentType: domain.IncidentOther, Title: "Ссылка", InsurancePolicyID: &otherPolicy}
	if _, err = owner.CreateIncidentCase(ctx, bad); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car policy link = %v", err)
	}

	editorScope := owner.scope
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, editorScope)
	if _, err = editor.IncidentCases(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor list = %v", err)
	}
	if _, err = editor.IncidentCase(ctx, 1); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor read = %v", err)
	}
	if _, err = editor.CreateIncidentCase(ctx, input); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor create = %v", err)
	}
}

func TestBenchmarksKAnonymityAndCohorts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	consent := BenchmarkConsent{Consent: true, Make: "BMW", Model: "3 Series", Generation: "G20", YearBand: "2020-2024", Engine: "B48", FuelType: "petrol"}
	populate := func(car *CarStore) {
		t.Helper()
		migrationExec(t, db, `
			INSERT INTO expenses(car_id, category, entry_date, amount_kopecks, liters_ml, odometer_km, created_at, updated_at)
			VALUES (?1, 'fuel', '2026-10-10', 200000, 30000, 1000, '', ''),
			       (?1, 'fuel', '2026-10-20', 200000, 40000, 1500, '', ''),
			       (?1, 'wash', '2026-10-21', 100000, NULL, 1500, '', '')`, car.scope.CarID)
		migrationExec(t, db, `
			INSERT INTO service_logs(car_id, kind, title, odometer_km, done_date, service_zones, created_at, updated_at)
			VALUES (?1, 'repair', 'private repair title', 40000, '2026-11-30', '["brakes"]', '', '')`, car.scope.CarID)
	}
	join := func(car *CarStore) {
		t.Helper()
		if err := car.JoinBenchmarks(ctx, consent); err != nil {
			t.Fatal(err)
		}
	}
	var owner *CarStore
	for i := 0; i < 9; i++ {
		car := provisionTestCar(t, db, int64(400+i))
		if i == 0 {
			owner = car
		}
		join(car)
		populate(car)
		if i == 0 {
			extra := migrationValue[domain.CarID](t, db, `
				INSERT INTO cars(user_id, name, created_at, updated_at) VALUES (?, 'BMW', '', '') RETURNING id`, car.scope.UserID)
			second := db.ForCar(domain.CarScope{UserID: car.scope.UserID, CarID: extra})
			join(second)
			populate(second)
		}
	}
	below, err := owner.Benchmarks(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if !below.OptedIn || !below.InsufficientSample || below.UniqueOwners != 0 || below.MedianFuelConsumptionTenths != nil ||
		below.MedianCostPerKmMinor != nil || len(below.Repairs) != 0 {
		t.Fatalf("below threshold leaked: %+v", below)
	}

	tenth := provisionTestCar(t, db, 409)
	join(tenth)
	sparse, err := owner.Benchmarks(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if sparse.InsufficientSample || sparse.UniqueOwners != 10 || sparse.MedianFuelConsumptionTenths != nil ||
		sparse.MedianCostPerKmMinor != nil || len(sparse.Repairs) != 0 {
		t.Fatalf("sparse samples must be suppressed per metric: %+v", sparse)
	}

	populate(tenth)
	report, err := owner.Benchmarks(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if report.InsufficientSample || report.UniqueOwners != 10 || report.Currency != "RUB" ||
		report.MedianFuelConsumptionTenths == nil || *report.MedianFuelConsumptionTenths != 80 ||
		report.MedianCostPerKmMinor == nil || *report.MedianCostPerKmMinor != 1000 ||
		len(report.Repairs) != 1 || report.Repairs[0].Zone != "brakes" || report.Repairs[0].Owners != 10 ||
		report.Repairs[0].MileageBand != "30000-60000" {
		t.Fatalf("report = %+v", report)
	}
	encoded, _ := json.Marshal(report)
	if strings.Contains(string(encoded), "private repair title") {
		t.Fatalf("free text leaked: %s", encoded)
	}

	other := provisionTestCar(t, db, 410)
	otherConsent := consent
	otherConsent.Model = "5 Series"
	if err := other.JoinBenchmarks(ctx, otherConsent); err != nil {
		t.Fatal(err)
	}
	otherReport, err := other.Benchmarks(ctx, now)
	if err != nil || !otherReport.InsufficientSample || otherReport.UniqueOwners != 0 ||
		otherReport.MedianCostPerKmMinor != nil || otherReport.MedianFuelConsumptionTenths != nil ||
		len(otherReport.Repairs) != 0 {
		t.Fatalf("small cohort leaked: %+v, %v", otherReport, err)
	}

	editorScope := owner.scope
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, editorScope)
	if _, err := editor.Benchmarks(ctx, now); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor report = %v", err)
	}
	if err := editor.JoinBenchmarks(ctx, consent); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor join = %v", err)
	}
	if err := editor.LeaveBenchmarks(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor leave = %v", err)
	}

	if err := owner.LeaveBenchmarks(ctx); err != nil {
		t.Fatal(err)
	}
	report, err = owner.Benchmarks(ctx, now)
	if err != nil || report.OptedIn || !report.InsufficientSample || report.UniqueOwners != 0 ||
		report.MedianCostPerKmMinor != nil || report.Repairs != nil {
		t.Fatalf("withdrawn report = %+v, %v", report, err)
	}
}

func TestBenchmarksCostSumsRefundBeforeClamping(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	consent := BenchmarkConsent{Consent: true, Make: "BMW", Model: "3 Series", Generation: "G20", YearBand: "2020-2024", Engine: "B48", FuelType: "petrol"}
	var owner *CarStore
	for i := 0; i < 10; i++ {
		car := provisionTestCar(t, db, int64(500+i))
		if i == 0 {
			owner = car
		}
		if err := car.JoinBenchmarks(ctx, consent); err != nil {
			t.Fatal(err)
		}
		expenseID := migrationValue[int64](t, db, `
			INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, odometer_km, created_at, updated_at)
			VALUES (?, '2026-10-10', 'service', 10000, 2000, '', '') RETURNING id`, car.scope.CarID)
		migrationExec(t, db, `
			INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, odometer_km, refund_of_expense_id, created_at, updated_at)
			VALUES (?, '2026-10-01', 'service', 10000, 1000, ?, '', '')`, car.scope.CarID, expenseID)
	}
	report, err := owner.Benchmarks(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if report.MedianCostPerKmMinor == nil || *report.MedianCostPerKmMinor != 0 {
		t.Fatalf("median cost per km = %v, want 0 (report %+v)", report.MedianCostPerKmMinor, report)
	}
}

func TestDeleteCarReturnsIncidentCaseFiles(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 530)
	carID := owner.scope.CarID
	caseID := migrationValue[int64](t, db, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, checklist_json, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'other', 'x', 'draft', '[]', '', '') RETURNING id`, carID, owner.scope.UserID)
	rel := "users/1/cars/1/attachments/incident.pdf"
	migrationExec(t, db, `
		INSERT INTO incident_case_files(case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at)
		VALUES (?, ?, ?, 'a.pdf', 'application/pdf', 10, '')`, caseID, carID, rel)
	if _, err := db.DB.ExecContext(ctx, `UPDATE cars SET archived_at = '2026-12-02' WHERE id = ?`, carID); err != nil {
		t.Fatal(err)
	}
	paths, err := db.DeleteCar(ctx, owner.scope.UserID, carID)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, path := range paths {
		if path == rel {
			found = true
		}
	}
	if !found {
		t.Fatalf("incident file missing from deleted car uploads: %v", paths)
	}
}

func TestMigration139BenchmarksAndIncidentCasesUpDown(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 139)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 138); err != nil {
		t.Fatalf("down to 138: %v", err)
	}
	for _, table := range []string{"incident_cases", "incident_case_files", "benchmark_consents"} {
		if exists, err := db.TableExists(ctx, table); err != nil || exists {
			t.Fatalf("%s after down: exists=%v err=%v", table, exists, err)
		}
	}
	if _, err := provider.UpTo(ctx, 139); err != nil {
		t.Fatalf("up to 139: %v", err)
	}
	for _, table := range []string{"incident_cases", "incident_case_files", "benchmark_consents"} {
		if exists, err := db.TableExists(ctx, table); err != nil || !exists {
			t.Fatalf("%s after up: exists=%v err=%v", table, exists, err)
		}
	}
	car := migrationCar(t, db, 520)
	caseID := migrationValue[int64](t, db, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, checklist_json, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'accident', 'ДТП', 'draft', '[{"key":"safety","label":"x","done":false}]', '', '') RETURNING id`,
		car.scope.CarID, car.scope.UserID)
	migrationExec(t, db, `
		INSERT INTO incident_case_files(case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at)
		VALUES (?, ?, 'users/1/cars/1/attachments/a.pdf', 'a.pdf', 'application/pdf', 10, '')`,
		caseID, car.scope.CarID)
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'unknown', 'x', 'draft', '', '')`, car.scope.CarID, car.scope.UserID); err == nil {
		t.Fatal("invalid incident type accepted")
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, checklist_json, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'other', 'x', 'draft', '{}', '', '')`, car.scope.CarID, car.scope.UserID); err == nil {
		t.Fatal("non-array checklist accepted")
	}
	if _, err := provider.DownTo(ctx, 138); err != nil {
		t.Fatalf("down after use: %v", err)
	}
	assertMigrationForeignKeys(t, db)
}
