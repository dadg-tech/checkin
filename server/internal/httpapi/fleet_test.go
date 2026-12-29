package httpapi_test

import (
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
)

func TestFleetEndpointsAuthProfileOverviewAndExport(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), auth.Config{DevBypass: true, OwnerTelegramID: ownerID}, "")
	api := garage.handler

	for _, tc := range []struct{ method, path, body string }{
		{"GET", "/api/v1/fleet/overview", ""},
		{"GET", "/api/v1/fleet/profile", ""},
		{"PUT", "/api/v1/fleet/profile", `{"enabled":true,"baseCurrency":"RUB"}`},
		{"GET", "/api/v1/fleet/export.csv", ""},
	} {
		requireStatus(t, request(api, tc.method, tc.path, tc.body, nil), http.StatusUnauthorized)
	}

	owner := devLoginAs(t, api, ownerID)
	other := loginAs(t, api, ownerID+55)
	initialCars := listCars(t, api, owner)
	if len(initialCars) != 1 {
		t.Fatalf("initial owner cars = %d", len(initialCars))
	}
	defaultCarID := initialCars[0].ID
	createCar := func(name, currency string) domain.CarOption {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"name": name, "currency": currency})
		w := request(api, http.MethodPost, carsPath, string(body), owner)
		requireStatus(t, w, http.StatusCreated)
		return response[struct {
			Car domain.CarOption `json:"car"`
		}](t, w, http.StatusCreated).Car
	}
	usdCar := createCar("Fleet USD", "USD")
	createCar("Fleet Third", "RUB")
	archivedCar := createCar("Fleet Archived", "RUB")
	requireStatus(t, request(api, http.MethodPost, carsPath+"/"+strconv.FormatInt(int64(archivedCar.ID), 10)+"/archive", "", owner), http.StatusNoContent)
	otherCarID := listCars(t, api, other)[0].ID

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := garage.db.DB.ExecContext(t.Context(), query, args...); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	queryID := func(query string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := garage.db.DB.QueryRowContext(t.Context(), query, args...).Scan(&id); err != nil {
			t.Fatalf("query id %q: %v", query, err)
		}
		return id
	}

	// Profile defaults, update validation and cross-user isolation.
	defaultProfile := response[domain.FleetProfile](t, request(api, http.MethodGet, "/api/v1/fleet/profile", "", owner), http.StatusOK)
	if defaultProfile.Enabled || defaultProfile.BaseCurrency != "RUB" || defaultProfile.CompanyName != "" || defaultProfile.TaxID != "" {
		t.Fatalf("default fleet profile = %+v", defaultProfile)
	}
	putProfile := request(api, http.MethodPut, "/api/v1/fleet/profile",
		`{"enabled":true,"baseCurrency":" usd ","companyName":"  Fleet LLC  ","taxId":" TAX-9 "}`, owner)
	saved := response[domain.FleetProfile](t, putProfile, http.StatusOK)
	if !saved.Enabled || saved.BaseCurrency != "USD" || saved.CompanyName != "Fleet LLC" || saved.TaxID != "TAX-9" || saved.UpdatedAt == "" {
		t.Fatalf("saved fleet profile = %+v", saved)
	}
	requireErrorCode(t, request(api, http.MethodPut, "/api/v1/fleet/profile",
		`{"enabled":true,"baseCurrency":"XXX","companyName":"","taxId":""}`, owner),
		http.StatusBadRequest, "validation_error", "baseCurrency")
	requireErrorCode(t, request(api, http.MethodPut, "/api/v1/fleet/profile",
		`{"enabled":true,"baseCurrency":"RUB","companyName":"line\nbreak","taxId":""}`, owner),
		http.StatusBadRequest, "validation_error", "companyName")
	otherProfile := response[domain.FleetProfile](t, request(api, http.MethodGet, "/api/v1/fleet/profile", "", other), http.StatusOK)
	if otherProfile.Enabled || otherProfile.CompanyName != "" {
		t.Fatalf("owner profile leaked to another user: %+v", otherProfile)
	}
	response[domain.FleetProfile](t, request(api, http.MethodPut, "/api/v1/fleet/profile",
		`{"enabled":true,"baseCurrency":"EUR","companyName":"Other LLC","taxId":"OTHER"}`, other), http.StatusOK)
	ownerReloaded := response[domain.FleetProfile](t, request(api, http.MethodGet, "/api/v1/fleet/profile", "", owner), http.StatusOK)
	if ownerReloaded != saved {
		t.Fatalf("owner profile changed by other user: %+v", ownerReloaded)
	}

	// Seed compliance, expenses and odometer history relative to today.
	today := time.Now()
	date := func(days int) string { return today.AddDate(0, 0, days).Format(time.DateOnly) }
	exec(`INSERT INTO maintenance_items
		(car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'service', 'Oil', '', ?, 14, 1000, '', ''),
		       (?, 'document', 'STS', '', ?, 14, 0, '', '')`,
		defaultCarID, date(-5), defaultCarID, date(5))
	exec(`INSERT INTO insurance_policies
		(car_id, company, policy_number, kind, start_date, end_date, created_at, updated_at)
		VALUES (?, 'Alpha', 'OSAGO-1', 'osago', ?, ?, '', ''),
		       (?, 'Beta', 'KASKO-1', 'kasko', ?, ?, '', '')`,
		defaultCarID, date(-365), date(-1), defaultCarID, date(-300), date(90))
	exec(`INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_at)
		VALUES (?, 1000, '2024-01-01', 'manual', ''), (?, 3000, '2024-06-01', 'manual', ''),
		       (?, 400, '2024-02-01', 'manual', ''), (?, 900, '2024-06-10', 'manual', '')`,
		defaultCarID, defaultCarID, usdCar.ID, usdCar.ID)

	fuelID := queryID(`INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, subcategory, external_transaction_id, created_at, updated_at)
		VALUES (?, '2026-11-15', 'fuel', 100000, ?, '-cmd', '+SUM(A1)', '', '') RETURNING id`,
		defaultCarID, `=HYPERLINK("http://evil")`)
	exec(`INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, refund_of_expense_id, created_at, updated_at)
		VALUES (?, '2026-12-01', 'other', 20000, 'Refund', ?, '', '')`, defaultCarID, fuelID)
	exec(`INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
		VALUES (?, '2026-12-05', 'service', 50000, 'Service', '', ''),
		       (?, '2026-12-06', 'other', 999999, 'Archived', '', ''),
		       (?, '2026-12-07', 'other', 777777, 'Other user', '', '')`,
		usdCar.ID, archivedCar.ID, otherCarID)

	overview := response[domain.FleetOverview](t, request(api, http.MethodGet, "/api/v1/fleet/overview", "", owner), http.StatusOK)
	if overview.ActiveCarCount != 3 || !overview.FleetModeEligible || len(overview.Matrix) != 3 ||
		overview.Profile.CompanyName != "Fleet LLC" {
		t.Fatalf("fleet overview = %+v", overview)
	}
	if overview.Matrix[0].CarID != defaultCarID || overview.Matrix[0].Overall != domain.FleetComplianceOverdue ||
		overview.Matrix[0].Maintenance.Overdue != 1 || overview.Matrix[0].Documents.DueSoon != 1 ||
		overview.Matrix[0].Insurance.Overdue != 1 || overview.Matrix[0].Insurance.OK != 1 {
		t.Fatalf("compliance matrix = %+v", overview.Matrix)
	}
	if len(overview.Currencies) != 2 || overview.Currencies[0].Currency != "RUB" ||
		overview.Currencies[1].Currency != "USD" {
		t.Fatalf("currency summaries = %+v", overview.Currencies)
	}
	if overview.Currencies[0].TotalKopecks.Int64() != 80000 || overview.Currencies[0].DistanceKm != 2000 ||
		overview.Currencies[0].CostPerKmKopecks.Int64() != 40 ||
		overview.Currencies[1].TotalKopecks.Int64() != 50000 || overview.Currencies[1].DistanceKm != 500 ||
		overview.Currencies[1].CostPerKmKopecks.Int64() != 100 {
		t.Fatalf("currency TCO = %+v", overview.Currencies)
	}

	otherOverview := response[domain.FleetOverview](t, request(api, http.MethodGet, "/api/v1/fleet/overview", "", other), http.StatusOK)
	if otherOverview.ActiveCarCount != 1 || len(otherOverview.Matrix) != 1 || otherOverview.Matrix[0].CarID != otherCarID ||
		len(otherOverview.Currencies) != 1 || otherOverview.Currencies[0].TotalKopecks.Int64() != 777777 {
		t.Fatalf("other user overview leaked data = %+v", otherOverview)
	}

	// Accounting export with formula escaping, filters and isolation.
	export := request(api, http.MethodGet, "/api/v1/fleet/export.csv", "", owner)
	requireStatus(t, export, http.StatusOK)
	if export.Header().Get("Content-Type") != "text/csv; charset=utf-8" ||
		export.Header().Get("Content-Disposition") != `attachment; filename="checkin-fleet-expenses.csv"` {
		t.Fatalf("export headers = %v", export.Header())
	}
	records, err := csv.NewReader(strings.NewReader(export.Body.String())).ReadAll()
	if err != nil || len(records) != 4 || len(records[0]) != 15 {
		t.Fatalf("export records = %d, err = %v", len(records), err)
	}
	fuelRow := records[1]
	if fuelRow[0] != strconv.FormatInt(int64(defaultCarID), 10) || fuelRow[1] != "Мой автомобиль" ||
		fuelRow[5] != "'-cmd" || fuelRow[6] != "1000.00" || fuelRow[7] != "RUB" ||
		fuelRow[10] != `'=HYPERLINK("http://evil")` || fuelRow[14] != "'+SUM(A1)" {
		t.Fatalf("fuel export row = %v", fuelRow)
	}
	if records[2][12] != "true" || records[3][0] != strconv.FormatInt(int64(usdCar.ID), 10) || records[3][6] != "500.00" || records[3][7] != "USD" {
		t.Fatalf("refund/usd export rows = %v / %v", records[2], records[3])
	}

	exportQuery := func(query url.Values) *httptest.ResponseRecorder {
		return request(api, http.MethodGet, "/api/v1/fleet/export.csv?"+query.Encode(), "", owner)
	}
	fromRows := request(api, http.MethodGet, "/api/v1/fleet/export.csv?from=2026-12-01", "", owner)
	requireStatus(t, fromRows, http.StatusOK)
	if parsed, err := csv.NewReader(strings.NewReader(fromRows.Body.String())).ReadAll(); err != nil || len(parsed) != 3 {
		t.Fatalf("from filter rows = %d, %v", len(parsed), err)
	}
	toRows := request(api, http.MethodGet, "/api/v1/fleet/export.csv?to=2026-11-30", "", owner)
	requireStatus(t, toRows, http.StatusOK)
	if parsed, err := csv.NewReader(strings.NewReader(toRows.Body.String())).ReadAll(); err != nil || len(parsed) != 2 {
		t.Fatalf("to filter rows = %d, %v", len(parsed), err)
	}
	carRows := request(api, http.MethodGet, "/api/v1/fleet/export.csv?carId="+strconv.FormatInt(int64(usdCar.ID), 10), "", owner)
	requireStatus(t, carRows, http.StatusOK)
	if parsed, err := csv.NewReader(strings.NewReader(carRows.Body.String())).ReadAll(); err != nil || len(parsed) != 2 ||
		parsed[1][0] != strconv.FormatInt(int64(usdCar.ID), 10) {
		t.Fatalf("car filter rows = %v, %v", parsed, err)
	}
	requireErrorCode(t, exportQuery(url.Values{"carId": {strconv.FormatInt(int64(otherCarID), 10)}}), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, exportQuery(url.Values{"from": {"bad-date"}}), http.StatusBadRequest, "validation_error", "from")
	requireErrorCode(t, exportQuery(url.Values{"to": {"bad-date"}}), http.StatusBadRequest, "validation_error", "to")
	requireErrorCode(t, exportQuery(url.Values{"from": {"2026-12-10"}, "to": {"2026-12-01"}}), http.StatusBadRequest, "validation_error", "from")
	requireErrorCode(t, exportQuery(url.Values{"carId": {"abc"}}), http.StatusBadRequest, "validation_error", "carId")
}

func TestDADGPayFleetTierAndSelfHostUnlimitedOwner(t *testing.T) {
	t.Parallel()
	garage := payGarageWithCatalog(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/trial-eligibility") {
			_, _ = w.Write([]byte(`{"eligible":true}`))
			return
		}
		if r.URL.Path != "/internal/v1/bindings/fleetlink/entitlements" {
			t.Errorf("unexpected Pay path %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"link_id": "fleetlink", "generation": 1, "product_id": "checkin", "revision": 1,
			"features":       map[string]any{"checkin.premium": true, "checkin.max_cars": 20, "checkin.analytics": true},
			"next_change_at": nil, "cache_until": time.Now().Add(time.Minute),
		})
	}, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{
            "checkout_enabled":true,
            "plans":[{"id":"fleet","app_id":"checkin","features":{"checkin.premium":true,"checkin.analytics":true,"checkin.max_cars":20}}],
            "prices":[{"id":"price-30","plan_version_id":"fleet","currency":"RUB","amount":99000,"duration":{"kind":"fixed","unit":"day","count":30}}],
            "trial_policies":[{"id":"trial-30","plan_version_id":"fleet","duration":{"kind":"fixed","unit":"day","count":30}}]
        }`))
	})
	api := garage.handler

	guest := loginAs(t, api, ownerID+9)
	guestUser := response[auth.Session](t, request(api, http.MethodGet, "/api/v1/me", "", guest), http.StatusOK).User
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), guestUser.ID, payIssuer, "fleet-guest", "fleetlink", 1); err != nil {
		t.Fatal(err)
	}
	view := response[billingView](t, request(api, http.MethodPost, billingPath, `{"action":"refresh"}`, guest), http.StatusOK)
	if view.Entitlements == nil || view.Entitlements.MaxCars != domain.FleetCarLimit || !view.Entitlements.ReportInsights ||
		len(view.Offers) != 1 || view.Offers[0].PriceKopecks != 99000 || !view.CanCheckout || !view.CanStartTrial {
		t.Fatalf("fleet billing view = %+v", view)
	}
	if current := response[auth.Session](t, request(api, http.MethodGet, "/api/v1/me", "", guest), http.StatusOK); current.User.CarLimit != domain.FleetCarLimit {
		t.Fatalf("fleet car limit = %d", current.User.CarLimit)
	}

	owner := devLoginAs(t, api, ownerID)
	ownerUser := response[auth.Session](t, request(api, http.MethodGet, "/api/v1/me", "", owner), http.StatusOK).User
	if ownerUser.CarLimit != domain.UnlimitedCarLimit {
		t.Fatalf("self-host owner limit before link = %d", ownerUser.CarLimit)
	}
	if err := garage.db.LinkDADGIdentityWithLink(t.Context(), ownerUser.ID, payIssuer, "fleet-owner", "fleetlink", 1); err != nil {
		t.Fatal(err)
	}
	response[billingView](t, request(api, http.MethodPost, billingPath, `{"action":"refresh"}`, owner), http.StatusOK)
	if current := response[auth.Session](t, request(api, http.MethodGet, "/api/v1/me", "", owner), http.StatusOK); current.User.CarLimit != domain.UnlimitedCarLimit {
		t.Fatalf("self-host owner limit downgraded to %d", current.User.CarLimit)
	}
}
