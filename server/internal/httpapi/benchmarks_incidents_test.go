package httpapi_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestBenchmarksHTTPKAnonymityAndOwnerOnly(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	cookies := make([]*http.Cookie, 10)
	cars := make([]domain.CarID, 10)
	const consent = `{"consent":true,"make":"BMW","model":"3 Series","generation":"G20","yearBand":"2020-2024","engine":"B48","fuelType":"petrol"}`
	populate := func(carID domain.CarID) {
		t.Helper()
		if _, err := g.db.DB.ExecContext(t.Context(), `
			INSERT INTO expenses(car_id, category, entry_date, amount_kopecks, liters_ml, odometer_km, created_at, updated_at)
			VALUES (?1, 'fuel', '2026-10-10', 200000, 30000, 1000, '', ''),
			       (?1, 'fuel', '2026-10-20', 200000, 40000, 1500, '', ''),
			       (?1, 'wash', '2026-10-21', 100000, NULL, 1500, '', '')`, carID); err != nil {
			t.Fatal(err)
		}
		if _, err := g.db.DB.ExecContext(t.Context(), `
			INSERT INTO service_logs(car_id, kind, title, odometer_km, done_date, service_zones, created_at, updated_at)
			VALUES (?1, 'repair', 'private repair', 40000, '2026-11-30', '["brakes"]', '', '')`, carID); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 10 {
		cookies[i] = loginAs(t, api, int64(701+i))
		cars[i] = domain.CarID(listCars(t, api, cookies[i])[0].ID)
	}
	path := func(id domain.CarID) string { return carPath(id) + "/benchmarks" }
	requireStatus(t, request(api, "GET", path(cars[0]), "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", path(cars[0]), `{"consent":false,"make":"BMW","model":"3"}`, cookies[0]), http.StatusBadRequest)
	for i := range 9 {
		requireStatus(t, request(api, "PUT", path(cars[i]), consent, cookies[i]), http.StatusNoContent)
		populate(cars[i])
	}
	get := func(i int) store.BenchmarkReport {
		t.Helper()
		return response[store.BenchmarkReport](t, request(api, "GET", path(cars[i]), "", cookies[i]), http.StatusOK)
	}
	if report := get(0); !report.InsufficientSample || report.UniqueOwners != 0 || report.MedianCostPerKmMinor != nil || report.MedianFuelConsumptionTenths != nil || len(report.Repairs) != 0 {
		t.Fatalf("below k leaked: %+v", report)
	}
	requireStatus(t, request(api, "PUT", path(cars[9]), consent, cookies[9]), http.StatusNoContent)
	if report := get(0); report.InsufficientSample || report.UniqueOwners != 10 || report.MedianCostPerKmMinor != nil {
		t.Fatalf("sparse metrics leaked: %+v", report)
	}
	populate(cars[9])
	report := get(0)
	if report.InsufficientSample || report.UniqueOwners != 10 || report.CohortKey == "" || report.Currency != "RUB" ||
		report.MedianFuelConsumptionTenths == nil || *report.MedianFuelConsumptionTenths != 80 ||
		report.MedianCostPerKmMinor == nil || *report.MedianCostPerKmMinor != 1000 ||
		len(report.Repairs) != 1 || report.Repairs[0].Zone != "brakes" {
		t.Fatalf("report = %+v", report)
	}
	body, _ := json.Marshal(report)
	if strings.Contains(string(body), "private repair") {
		t.Fatalf("leaked: %s", body)
	}

	editor := loginAs(t, api, 750)
	other := loginAs(t, api, 751)
	grantCarEditor(t, g, cars[0], 701, 750)
	requireStatus(t, request(api, "GET", path(cars[0]), "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "PUT", path(cars[0]), consent, editor), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", path(cars[0]), "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "GET", path(cars[0]), "", other), http.StatusNotFound)

	requireStatus(t, request(api, "DELETE", path(cars[0]), "", cookies[0]), http.StatusNoContent)
	if report := get(0); report.OptedIn || !report.InsufficientSample || report.UniqueOwners != 0 {
		t.Fatalf("withdraw = %+v", report)
	}
}

func TestBenchmarkWithdrawalAllowedInReadOnlyMode(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner := devLogin(t, api)
	carID := domain.CarID(listCars(t, api, owner)[0].ID)
	path := carPath(carID) + "/benchmarks"
	const consent = `{"consent":true,"make":"BMW","model":"3 Series"}`
	requireStatus(t, request(api, "PUT", path, consent, owner), http.StatusNoContent)
	if _, err := g.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "PUT", path, consent, owner), http.StatusForbidden, "READ_ONLY", "")
	before := response[store.BenchmarkReport](t, request(api, "GET", path, "", owner), http.StatusOK)
	if !before.OptedIn {
		t.Fatalf("read-only owner lost benchmark consent: %+v", before)
	}
	requireStatus(t, request(api, "DELETE", path, "", owner), http.StatusNoContent)
	after := response[store.BenchmarkReport](t, request(api, "GET", path, "", owner), http.StatusOK)
	if after.OptedIn || !after.InsufficientSample || after.UniqueOwners != 0 {
		t.Fatalf("withdrawal in read-only mode failed: %+v", after)
	}
}

func TestIncidentArchivedCarCannotUploadFiles(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner := loginAs(t, api, 811)
	carID := domain.CarID(listCars(t, api, owner)[0].ID)
	base := carPath(carID) + "/incidents"
	created := response[domain.IncidentCase](t, request(api, "POST", base,
		`{"incidentDate":"2026-12-01","incidentType":"glass","title":"Скол"}`, owner), http.StatusCreated)
	itemPath := fmt.Sprintf("%s/%d", base, created.ID)
	if _, err := g.db.DB.ExecContext(t.Context(), `UPDATE cars SET archived_at = '2026-12-02' WHERE id = ?`, carID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, multipartRequest(t, api, itemPath+"/files", owner, "file", "act.jpg", jpegWithGPS(t, 8, 8), nil), http.StatusNotFound)
	files := response[struct {
		Items []domain.IncidentCaseFile `json:"items"`
	}](t, request(api, "GET", itemPath+"/files", "", owner), http.StatusOK)
	if len(files.Items) != 0 {
		t.Fatalf("archived car accepted incident upload: %+v", files.Items)
	}
	requireStatus(t, request(api, "POST", base,
		`{"incidentDate":"2026-12-01","incidentType":"glass","title":"Скрытый"}`, owner), http.StatusNotFound)
}

func TestIncidentCaseHTTPLifecycleFilesAndDossier(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner := loginAs(t, api, 801)
	other := loginAs(t, api, 802)
	carID := domain.CarID(listCars(t, api, owner)[0].ID)
	otherCarID := domain.CarID(listCars(t, api, other)[0].ID)
	ctx := t.Context()
	var policyID, expenseID, logID int64
	if err := g.db.DB.QueryRowContext(ctx, `
		INSERT INTO insurance_policies(car_id, company, policy_number, kind, start_date, end_date, notes, created_at, updated_at)
		VALUES (?, 'Альфа', 'POL-9', 'kasko', '2026-01-01', '2026-12-31', 'private policy', '', '') RETURNING id`, carID).Scan(&policyID); err != nil {
		t.Fatal(err)
	}
	if err := g.db.DB.QueryRowContext(ctx, `
		INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2026-11-20', 'service', 150000, '', '') RETURNING id`, carID).Scan(&expenseID); err != nil {
		t.Fatal(err)
	}
	if err := g.db.DB.QueryRowContext(ctx, `
		INSERT INTO service_logs(car_id, kind, title, done_date, amount_kopecks, created_at, updated_at)
		VALUES (?, 'repair', 'Ремонт', '2026-11-21', 120000, '', '') RETURNING id`, carID).Scan(&logID); err != nil {
		t.Fatal(err)
	}
	if _, err := g.db.DB.ExecContext(ctx, `INSERT INTO car_notes(car_id, kind, body, created_at) VALUES (?, 'note', 'very private car note', '')`, carID); err != nil {
		t.Fatal(err)
	}
	var otherPolicyID int64
	if err := g.db.DB.QueryRowContext(ctx, `
		INSERT INTO insurance_policies(car_id, company, policy_number, kind, start_date, end_date, created_at, updated_at)
		VALUES (?, 'Другая', 'POL-10', 'osago', '2026-01-01', '2026-12-31', '', '') RETURNING id`, otherCarID).Scan(&otherPolicyID); err != nil {
		t.Fatal(err)
	}

	base := carPath(carID) + "/incidents"
	payload := fmt.Sprintf(`{"incidentDate":"2026-12-01","incidentType":"accident","title":"ДТП","locationNote":"Казань","insurancePolicyId":%d,"claimNumber":"CL-9","claimStatus":"reported","estimatedDamageMinor":200000,"payoutMinor":150000,"checklist":[{"key":"safety","done":true}],"notes":"note","linkedExpenseId":%d,"linkedServiceLogId":%d}`, policyID, expenseID, logID)
	requireStatus(t, request(api, "POST", base, payload, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", base, payload, other), http.StatusNotFound)
	wrongLink := fmt.Sprintf(`{"incidentDate":"2026-12-01","incidentType":"other","title":"x","insurancePolicyId":%d}`, otherPolicyID)
	requireStatus(t, request(api, "POST", base, wrongLink, owner), http.StatusNotFound)
	created := response[domain.IncidentCase](t, request(api, "POST", base, payload, owner), http.StatusCreated)
	if created.ID == 0 || created.ClaimStatus != domain.ClaimReported || len(created.Checklist) == 0 || !created.Checklist[0].Done {
		t.Fatalf("created = %+v", created)
	}
	list := response[struct {
		Items []domain.IncidentCase `json:"items"`
	}](t, request(api, "GET", base, "", owner), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].ID != created.ID {
		t.Fatalf("list = %+v", list)
	}
	itemPath := fmt.Sprintf("%s/%d", base, created.ID)
	requireStatus(t, request(api, "GET", itemPath, "", other), http.StatusNotFound)
	got := response[domain.IncidentCase](t, request(api, "GET", itemPath, "", owner), http.StatusOK)
	if got.ID != created.ID {
		t.Fatalf("get = %+v", got)
	}
	updated := response[domain.IncidentCase](t, request(api, "PUT", itemPath, strings.Replace(payload, `"claimStatus":"reported"`, `"claimStatus":"paid"`, 1), owner), http.StatusOK)
	if updated.ClaimStatus != domain.ClaimPaid {
		t.Fatalf("updated = %+v", updated)
	}

	requireErrorCode(t, multipartRequest(t, api, itemPath+"/files", owner, "file", "act.pdf", []byte("%PDF-1.4 incident evidence"), nil),
		http.StatusUnsupportedMediaType, "invalid_attachment", "file")
	photo := jpegWithGPS(t, 16, 8)
	uploaded := response[domain.IncidentCaseFile](t, multipartRequest(t, api, itemPath+"/files", owner, "file", "act.jpg", photo, nil), http.StatusCreated)
	if uploaded.ID == 0 || uploaded.OriginalName != "act.jpg" || uploaded.MimeType != "image/jpeg" {
		t.Fatalf("upload = %+v", uploaded)
	}
	files := response[struct {
		Items []domain.IncidentCaseFile `json:"items"`
	}](t, request(api, "GET", itemPath+"/files", "", owner), http.StatusOK)
	if len(files.Items) != 1 {
		t.Fatalf("files = %+v", files)
	}
	fileURL := fmt.Sprintf("%s/files/%d", itemPath, uploaded.ID)
	download := request(api, "GET", fileURL, "", owner)
	requireStatus(t, download, http.StatusOK)
	if bytes.Equal(download.Body.Bytes(), photo) || bytes.Contains(download.Body.Bytes(), []byte("Exif\x00\x00")) ||
		download.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("download = %q %v", download.Body.String(), download.Header())
	}
	requireStatus(t, request(api, "GET", fileURL, "", other), http.StatusNotFound)

	dossier := response[domain.IncidentDossier](t, request(api, "GET", itemPath+"/export", "", owner), http.StatusOK)
	if dossier.Incident.ID != created.ID || dossier.Policy == nil || dossier.Policy.PolicyNumber != "POL-9" ||
		dossier.LinkedExpense == nil || dossier.LinkedExpense.AmountKopecks != 150000 ||
		dossier.LinkedService == nil || len(dossier.Files) != 1 || dossier.ChecklistProgress.Done != 1 {
		t.Fatalf("dossier = %+v", dossier)
	}
	dossierJSON, _ := json.Marshal(dossier)
	if strings.Contains(string(dossierJSON), "private policy") || strings.Contains(string(dossierJSON), "very private car note") {
		t.Fatalf("dossier leaked private data: %s", dossierJSON)
	}

	editor := loginAs(t, api, 803)
	grantCarEditor(t, g, carID, 801, 803)
	requireStatus(t, request(api, "GET", base, "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "GET", itemPath, "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "GET", itemPath+"/export", "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "PUT", itemPath, payload, editor), http.StatusForbidden)
	requireStatus(t, request(api, "POST", itemPath+"/files", payload, editor), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", fileURL, "", editor), http.StatusForbidden)

	requireStatus(t, request(api, "DELETE", fileURL, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", fileURL, "", owner), http.StatusNotFound)
	multipartRequest(t, api, itemPath+"/files", owner, "file", "act2.jpg", photo, nil)
	requireStatus(t, request(api, "DELETE", itemPath, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", itemPath, "", owner), http.StatusNotFound)
}
