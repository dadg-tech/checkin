package garagemcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func newOwnershipSession(t *testing.T, db *store.Store, userID domain.UserID, scopes store.MCPScopes, grant *store.MCPCarGrant) *mcp.ClientSession {
	t.Helper()
	a := &adapter{store: db, issuer: "https://drivein.test"}
	server := mcp.NewServer(&mcp.Implementation{Name: "checkin-test", Title: "Check-in Test", Version: "1"}, &mcp.ServerOptions{
		Instructions: serverInstructions,
	})
	a.registerContext(server, scopes)
	if scopes&store.MCPRead != 0 {
		a.registerOwnership(server)
	}
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, DisableLocalhostProtection: true,
	})
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := store.WithActor(r.Context(), userID)
		ctx = context.WithValue(ctx, authenticatedUserKey{}, userID)
		if grant != nil {
			ctx = context.WithValue(ctx, carGrantKey{}, *grant)
		}
		handler.ServeHTTP(w, r.WithContext(ctx))
	}))
	t.Cleanup(httpServer.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: httpServer.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func callOwnershipTool(t *testing.T, session *mcp.ClientSession, name string, args map[string]any, wantErr bool) string {
	t.Helper()
	result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil || result.IsError != wantErr {
		t.Fatalf("%s(%v) = %+v, err = %v", name, args, result, err)
	}
	data, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

const ownershipTestVIN = "WVWZZZ1JZXW000001"

func seedOwnershipFixture(t *testing.T, db *store.Store, scope domain.CarScope) *store.CarStore {
	t.Helper()
	ctx := t.Context()
	car := db.ForCar(scope)
	if _, err := car.UpdateCar(ctx, nil, func(c *domain.Car) error {
		c.Name, c.Spec, c.Plate = "Test car", "2.0T", "secret plate"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveCarPassport(ctx, domain.CarPassport{
		VIN: ownershipTestVIN, Items: []domain.CarPassportItem{{Key: "Масло", Value: "5W-30"}},
	}); err != nil {
		t.Fatal(err)
	}
	for _, reading := range []struct {
		date string
		km   int64
	}{{"2024-01-31", 10000}, {"2024-02-29", 10200}} {
		if _, _, err := car.CreateReading(ctx, reading.km, reading.date); err != nil {
			t.Fatal(err)
		}
	}
	for _, expense := range []domain.Expense{
		{Date: "2024-02-01", Category: domain.Insurance, Amount: 366000, Source: domain.Manual},
		{Date: "2024-02-05", Category: domain.Fuel, Amount: 400000, LitersML: new(int64(40000)), Source: domain.Manual},
		{Date: "2024-02-06", Category: domain.Wash, Amount: 100000, Source: domain.Manual},
		{Date: "2024-02-10", Category: domain.Parking, Amount: 5100, Source: domain.Manual},
	} {
		if _, _, err := car.CreateExpenseWithTemplate(ctx, expense, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Замена масла",
		WorkInput: domain.WorkInput{DoneDate: "2024-03-15", Amount: new(domain.Kopecks(510001)), OdometerKm: new(int64(12000))},
	}, "ownership-service"); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Стук", Severity: domain.SeverityHigh, ReportedDate: "2024-04-20"}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2024-05-01", OdometerKm: 15000}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveMarketWatch(ctx, store.MarketWatch{
		Model: market.Model{ID: "kia/rio", Make: "Kia", Name: "Rio"}, Year: 2024, UpdatedAt: time.Now(),
		Months: []market.Point{
			{Month: "2024-01", PriceKopecks: 130000000, ListingCount: 10},
			{Month: "2024-02", PriceKopecks: 129000000, ListingCount: 12},
		},
	}); err != nil {
		t.Fatal(err)
	}
	return car
}

func assertNoOwnershipSecrets(t *testing.T, body string) {
	t.Helper()
	for _, secret := range []string{ownershipTestVIN, "secret plate", "5W-30", "Private sender name"} {
		if strings.Contains(body, secret) {
			t.Fatalf("leaked %q: %s", secret, body)
		}
	}
}

func TestMCPOwnershipCostAndCostPerKm(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	seedOwnershipFixture(t, db, owner)
	second, err := db.CreateCar(ctx, owner.UserID, "Empty car")
	if err != nil {
		t.Fatal(err)
	}
	session := newOwnershipSession(t, db, owner.UserID, store.MCPRead, nil)
	type args = map[string]any
	in := args{"month": "2024-02", "period": "month"}

	got := callOwnershipTool(t, session, "get_ownership_cost", in, false)
	for _, want := range []string{
		`"period":"month"`, `"month":"2024-02"`, `"currency":"RUB"`,
		`"from":"2024-02-01"`, `"through":"2024-02-29"`, `"days":29`, `"distanceKm":200`,
		`"fuelWashKopecks":"500000"`, `"parkingKopecks":"5100"`, `"otherKopecks":"0"`, `"runningKopecks":"505100"`,
		`"maintenanceKopecks":"29000"`, `"insuranceKopecks":"29000"`, `"serviceKopecks":"0"`, `"tiresKopecks":"0"`,
		`"totalKopecks":"534100"`, `"costPerKmKopecks":"2671"`, `"costPerDayKopecks":"18417"`,
		`"cashTotalKopecks":"871100"`, `"marketIncluded":false`, `"marketChangeKopecks":null`, `"marketChange":{`,
		`"amountKopecks":"1000000"`, `"fromMonth":"2024-01"`, `"throughMonth":"2024-02"`,
		`"startPriceKopecks":"130000000"`, `"endPriceKopecks":"129000000"`, `"projected":false`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("get_ownership_cost missing %q in %s", want, got)
		}
	}
	assertNoOwnershipSecrets(t, got)

	included := callOwnershipTool(t, session, "get_ownership_cost", args{"month": "2024-02", "period": "month", "includeDepreciation": true}, false)
	for _, want := range []string{
		`"totalKopecks":"1534100"`, `"marketIncluded":true`, `"marketChangeKopecks":"1000000"`,
		`"costPerKmKopecks":"7671"`, `"costPerDayKopecks":"52900"`,
	} {
		if !strings.Contains(included, want) {
			t.Errorf("included ownership cost missing %q in %s", want, included)
		}
	}
	assertNoOwnershipSecrets(t, included)

	perKm := callOwnershipTool(t, session, "get_cost_per_km", in, false)
	for _, want := range []string{
		`"from":"2024-02-01"`, `"through":"2024-02-29"`, `"days":29`, `"distanceKm":200`,
		`"costPerKmKopecks":"2671"`, `"costPerDayKopecks":"18417"`,
		`"cash":{`, `"entryCount":4`, `"costPerKmKopecks":"4356"`,
		`"ownershipCost":{`, `"totalKopecks":"534100"`, `"marketIncluded":false`,
	} {
		if !strings.Contains(perKm, want) {
			t.Errorf("get_cost_per_km missing %q in %s", want, perKm)
		}
	}
	assertNoOwnershipSecrets(t, perKm)
	perKmIncluded := callOwnershipTool(t, session, "get_cost_per_km", args{"month": "2024-02", "period": "month", "includeDepreciation": true}, false)
	if !strings.Contains(perKmIncluded, `"costPerKmKopecks":"7671"`) || !strings.Contains(perKmIncluded, `"totalKopecks":"1534100"`) || !strings.Contains(perKmIncluded, `"marketIncluded":true`) {
		t.Fatalf("included cost per km = %s", perKmIncluded)
	}

	empty := callOwnershipTool(t, session, "get_ownership_cost", args{"carId": second.ID, "month": "2024-02", "period": "month"}, false)
	if !strings.Contains(empty, `"ownershipCost":null`) || !strings.Contains(empty, `"cashTotalKopecks":"0"`) || !strings.Contains(empty, `"marketChange":null`) {
		t.Fatalf("empty ownership cost = %s", empty)
	}
	for _, bad := range []args{
		{"month": "2024-13", "period": "month"},
		{"month": "2024-02", "period": "weekly"},
		{"carId": other.CarID, "month": "2024-02", "period": "month"},
	} {
		callOwnershipTool(t, session, "get_ownership_cost", bad, true)
		callOwnershipTool(t, session, "get_cost_per_km", bad, true)
	}
}

func TestMCPOwnershipForecastsAndHealth(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	if _, err := car.UpdateCar(ctx, nil, func(c *domain.Car) error {
		c.Name, c.Spec, c.Plate = "Forecast car", "1.8", "hidden plate"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveCarPassport(ctx, domain.CarPassport{VIN: ownershipTestVIN}); err != nil {
		t.Fatal(err)
	}
	today := domain.Today()
	var firstExpense domain.Expense
	for i := int64(1); i <= 4; i++ {
		month := domain.AddCalendarMonths(today[:7]+"-01", -i)[:7]
		expense, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: month + "-05", Category: domain.Fuel, Amount: 100000, LitersML: new(int64(40000)), Source: domain.Manual,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		if i == 1 {
			firstExpense = expense
		}
	}
	dueToday := today
	dueLater := domain.AddCalendarDays(today, 40)
	for _, item := range []domain.MaintenanceItem{
		func() domain.MaintenanceItem {
			item := domain.NewMaintenance(domain.MaintenanceService)
			item.Title, item.DueDate, item.ExpectedAmountKopecks = "Масло", &dueToday, new(domain.Kopecks(250000))
			return item
		}(),
		func() domain.MaintenanceItem {
			item := domain.NewMaintenance(domain.MaintenanceService)
			item.Title, item.DueDate, item.ExpectedAmountKopecks = "Тормоза", &dueLater, new(domain.Kopecks(500000))
			return item
		}(),
		func() domain.MaintenanceItem {
			item := domain.NewMaintenance(domain.MaintenanceService)
			item.Title, item.DueDate = "Без цены", &dueToday
			return item
		}(),
	} {
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Стук", Severity: domain.SeverityHigh, ReportedDate: today}); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Скрип", Severity: domain.SeverityLow, ReportedDate: today}); err != nil {
		t.Fatal(err)
	}
	resolved, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Закрытая", Severity: domain.SeverityMedium, ReportedDate: today})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.ResolveIssue(ctx, resolved.ID, domain.ResolveIssueInput{
		WorkInput: domain.WorkInput{DoneDate: today, Comment: "исправлено"},
	}, "ownership-resolve", today); err != nil {
		t.Fatal(err)
	}
	expenseID := firstExpense.ID
	for i, input := range []domain.WarrantyInput{
		{ExpenseID: &expenseID, Title: "По гарантии", StartDate: today, Months: 12},
		{ExpenseID: &expenseID, Title: "Истекла", StartDate: domain.AddCalendarMonths(today, -24), Months: 12},
	} {
		id := fmt.Sprintf("abcdef01-1234-4567-1234-12345678901%d", i)
		if err := car.SaveWarranty(ctx, id, input, today); err != nil {
			t.Fatal(err)
		}
	}

	session := newOwnershipSession(t, db, owner.UserID, store.MCPRead, nil)
	type args = map[string]any

	forecast := callOwnershipTool(t, session, "get_expense_forecast", args{}, false)
	for _, want := range []string{
		`"month":"` + domain.CurrentMonth() + `"`, `"currency":"RUB"`, `"monthlyNorm":{`,
		`"regularKopecks":"100000"`, `"reserveKopecks":"250000"`, `"oneOffKopecks":"0"`, `"totalKopecks":"350000"`, `"historyMonths":4`, `"reason":null`,
		`"totalKopecks":"750000"`, `"monthlyReserveKopecks":"250000"`, `"unknownCount":1`, `"incomplete":true`,
		`"title":"Масло"`, `"amountKopecks":"250000"`, `"title":"Тормоза"`, `"amountKopecks":"500000"`,
		`"title":"Без цены"`, `"amountKopecks":null`,
	} {
		if !strings.Contains(forecast, want) {
			t.Errorf("get_expense_forecast missing %q in %s", want, forecast)
		}
	}
	assertNoOwnershipSecrets(t, forecast)
	var forecastResult struct {
		Months []struct {
			Month                string
			RecurringBaseKopecks *string
			PlannedKopecks       string
			TotalKopecks         string
			UnknownCount         int
		}
	}
	if err := json.Unmarshal([]byte(forecast), &forecastResult); err != nil {
		t.Fatal(err)
	}
	if len(forecastResult.Months) == 0 || forecastResult.Months[0].Month != domain.CurrentMonth() ||
		forecastResult.Months[0].RecurringBaseKopecks == nil || *forecastResult.Months[0].RecurringBaseKopecks != "100000" ||
		forecastResult.Months[0].PlannedKopecks != "250000" || forecastResult.Months[0].TotalKopecks != "350000" ||
		forecastResult.Months[0].UnknownCount != 1 {
		t.Fatalf("forecast months = %+v", forecastResult.Months)
	}

	maintenance := callOwnershipTool(t, session, "get_maintenance_forecast", args{"limit": 2}, false)
	for _, want := range []string{
		`"asOf":"` + today + `"`, `"currency":"RUB"`, `"odometerKm":0`,
		`"dueSoonCount":2`, `"overdueCount":0`, `"okCount":1`,
		`"totalKopecks":"750000"`, `"monthlyReserveKopecks":"250000"`, `"unknownCount":1`,
		`"title":"Масло"`, `"title":"Без цены"`, `"hasMore":true`,
	} {
		if !strings.Contains(maintenance, want) {
			t.Errorf("get_maintenance_forecast missing %q in %s", want, maintenance)
		}
	}
	assertNoOwnershipSecrets(t, maintenance)
	var maintenanceResult struct {
		Items struct {
			HasMore bool
			Items   []struct{ Title string }
		}
	}
	if err := json.Unmarshal([]byte(maintenance), &maintenanceResult); err != nil {
		t.Fatal(err)
	}
	if !maintenanceResult.Items.HasMore || len(maintenanceResult.Items.Items) != 2 ||
		maintenanceResult.Items.Items[0].Title != "Масло" || maintenanceResult.Items.Items[1].Title != "Без цены" {
		t.Fatalf("maintenance limit = %s", maintenance)
	}

	health := callOwnershipTool(t, session, "get_vehicle_health", args{"limit": 1}, false)
	for _, want := range []string{
		`"name":"Forecast car"`, `"spec":"1.8"`, `"dueSoonCount":2`, `"overdueCount":0`, `"okCount":1`,
		`"openIssueCount":2`, `"resolvedIssueCount":1`, `"highSeverityOpenCount":1`,
		`"activeWarranties":1`, `"expiredWarranties":1`, `"hasMore":true`,
	} {
		if !strings.Contains(health, want) {
			t.Errorf("get_vehicle_health missing %q in %s", want, health)
		}
	}
	assertNoOwnershipSecrets(t, health)

	for _, tt := range []struct {
		name string
		in   args
	}{
		{"get_expense_forecast", args{"carId": other.CarID}},
		{"get_maintenance_forecast", args{"limit": 0}},
		{"get_maintenance_forecast", args{"limit": 101}},
		{"get_maintenance_forecast", args{"carId": other.CarID}},
		{"get_vehicle_health", args{"limit": 0}},
		{"get_vehicle_health", args{"carId": other.CarID}},
	} {
		callOwnershipTool(t, session, tt.name, tt.in, true)
	}
}

func TestMCPOwnershipTimelineAndReport(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := seedOwnershipFixture(t, db, owner)
	session := newOwnershipSession(t, db, owner.UserID, store.MCPRead, nil)
	type args = map[string]any

	page := callOwnershipTool(t, session, "get_car_timeline", args{"year": "2024", "limit": 3}, false)
	var timeline struct {
		Year           string
		AvailableYears []string
		Total          int
		Limit          int
		Offset         int
		HasMore        bool
		Items          []struct {
			Type          string
			ID            int64
			Date          string
			Title         string
			Category      string
			Kind          string
			Season        string
			AmountKopecks *string
			OdometerKm    *int64
		}
	}
	if err := json.Unmarshal([]byte(page), &timeline); err != nil {
		t.Fatal(err)
	}
	if timeline.Year != "2024" || timeline.Total != 11 || timeline.Limit != 3 || timeline.Offset != 0 || !timeline.HasMore ||
		len(timeline.Items) != 3 || timeline.Items[0].Type != store.TimelineTireChangeover || timeline.Items[0].Season != "summer" ||
		timeline.Items[1].Type != store.TimelineIssue || timeline.Items[2].Type != store.TimelineExpense {
		t.Fatalf("timeline page = %+v", timeline)
	}
	if len(timeline.AvailableYears) == 0 || timeline.AvailableYears[0] != "2024" {
		t.Fatalf("available years = %+v", timeline.AvailableYears)
	}
	assertNoOwnershipSecrets(t, page)

	last := callOwnershipTool(t, session, "get_car_timeline", args{"year": "2024", "limit": 3, "offset": 9}, false)
	var lastPage struct {
		HasMore bool
		Items   []struct {
			Type string
			Date string
		}
	}
	if err := json.Unmarshal([]byte(last), &lastPage); err != nil {
		t.Fatal(err)
	}
	if lastPage.HasMore || len(lastPage.Items) != 2 || lastPage.Items[0].Type != store.TimelineExpense ||
		lastPage.Items[0].Date != "2024-02-01" || lastPage.Items[1].Type != store.TimelineReading ||
		lastPage.Items[1].Date != "2024-01-31" {
		t.Fatalf("last timeline page = %s", last)
	}
	defaultYear := callOwnershipTool(t, session, "get_car_timeline", args{}, false)
	if !strings.Contains(defaultYear, `"year":"2024"`) || !strings.Contains(defaultYear, `"availableYears":["2024"]`) {
		t.Fatalf("default timeline year = %s", defaultYear)
	}
	service := callOwnershipTool(t, session, "get_car_timeline", args{"year": "2024", "limit": 100}, false)
	if !strings.Contains(service, `"type":"service"`) || !strings.Contains(service, `"title":"Замена масла"`) ||
		!strings.Contains(service, `"amountKopecks":"510001"`) {
		t.Fatalf("timeline service = %s", service)
	}
	assertNoOwnershipSecrets(t, service)

	for _, bad := range []args{
		{"year": "2024-01"}, {"year": "24"}, {"limit": 0}, {"limit": 101}, {"offset": -1},
		{"carId": other.CarID}, {"carId": 0},
	} {
		callOwnershipTool(t, session, "get_car_timeline", bad, true)
	}

	report := callOwnershipTool(t, session, "get_ownership_report", args{"month": "2024-02", "period": "month"}, false)
	for _, want := range []string{
		`"asOf":"` + domain.Today() + `"`, `"currency":"RUB"`, `"name":"Test car"`, `"spec":"2.0T"`,
		`"period":"month"`, `"cash":{`, `"totalKopecks":"871100"`, `"ownershipCost":{`, `"totalKopecks":"534100"`,
		`"market":{`, `"model":{"id":"kia/rio","make":"Kia","name":"Rio"}`, `"year":2024`, `"stale":false`,
		`"depreciation":{`, `"amountKopecks":"1000000"`, `"fromMonth":"2024-01"`, `"throughMonth":"2024-02"`,
		`"marketIncluded":false`, `"openIssueCount":1`, `"title":"Стук"`, `"recentWorks":{`,
		`"title":"Замена масла"`, `"amountKopecks":"510001"`,
	} {
		if !strings.Contains(report, want) {
			t.Errorf("get_ownership_report missing %q in %s", want, report)
		}
	}
	assertNoOwnershipSecrets(t, report)
	includedReport := callOwnershipTool(t, session, "get_ownership_report", args{"month": "2024-02", "period": "month", "includeDepreciation": true}, false)
	if !strings.Contains(includedReport, `"totalKopecks":"1534100"`) || !strings.Contains(includedReport, `"marketIncluded":true`) ||
		!strings.Contains(includedReport, `"marketChangeKopecks":"1000000"`) {
		t.Fatalf("included report = %s", includedReport)
	}

	dep := callOwnershipTool(t, session, "get_depreciation", args{"month": "2024-02", "period": "month"}, false)
	for _, want := range []string{
		`"from":"2024-02-01"`, `"through":"2024-02-29"`, `"days":29`, `"distanceKm":200`,
		`"market":{`, `"model":{"id":"kia/rio","make":"Kia","name":"Rio"}`, `"depreciation":{`,
		`"amountKopecks":"1000000"`, `"fromMonth":"2024-01"`, `"throughMonth":"2024-02"`,
		`"startPriceKopecks":"130000000"`, `"endPriceKopecks":"129000000"`, `"projected":false`,
	} {
		if !strings.Contains(dep, want) {
			t.Errorf("get_depreciation missing %q in %s", want, dep)
		}
	}
	if strings.Contains(dep, `"reason"`) {
		t.Fatalf("unexpected depreciation reason: %s", dep)
	}
	assertNoOwnershipSecrets(t, dep)

	if err := car.SaveMarketWatch(ctx, store.MarketWatch{
		Model: market.Model{ID: "kia/rio", Make: "Kia", Name: "Rio"}, Year: 2024, UpdatedAt: time.Now().Add(-48 * time.Hour),
		Months: []market.Point{{Month: "2024-01", PriceKopecks: 130000000}, {Month: "2024-02", PriceKopecks: 129000000}},
	}); err != nil {
		t.Fatal(err)
	}
	staleDep := callOwnershipTool(t, session, "get_depreciation", args{"month": "2024-02", "period": "month"}, false)
	if !strings.Contains(staleDep, `"stale":true`) || !strings.Contains(staleDep, `"depreciation":null`) || !strings.Contains(staleDep, `"reason":"stale_valuation"`) {
		t.Fatalf("stale depreciation = %s", staleDep)
	}
	staleCost := callOwnershipTool(t, session, "get_ownership_cost", args{"month": "2024-02", "period": "month", "includeDepreciation": true}, false)
	if !strings.Contains(staleCost, `"totalKopecks":"534100"`) || !strings.Contains(staleCost, `"marketIncluded":false`) || !strings.Contains(staleCost, `"marketChange":null`) {
		t.Fatalf("stale ownership cost = %s", staleCost)
	}
	if err := car.DeleteMarketWatch(ctx); err != nil {
		t.Fatal(err)
	}
	noWatch := callOwnershipTool(t, session, "get_depreciation", args{"month": "2024-02", "period": "month"}, false)
	if !strings.Contains(noWatch, `"market":null`) || !strings.Contains(noWatch, `"depreciation":null`) || !strings.Contains(noWatch, `"reason":"no_saved_valuation"`) {
		t.Fatalf("no watch depreciation = %s", noWatch)
	}
	emptyCar, err := db.CreateCar(ctx, owner.UserID, "Empty car")
	if err != nil {
		t.Fatal(err)
	}
	noTracking := callOwnershipTool(t, session, "get_depreciation", args{"carId": emptyCar.ID, "month": "2024-02", "period": "month"}, false)
	if !strings.Contains(noTracking, `"depreciation":null`) || !strings.Contains(noTracking, `"reason":"no_tracking_data"`) {
		t.Fatalf("no tracking depreciation = %s", noTracking)
	}

	prompts, err := session.ListPrompts(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, prompt := range prompts.Prompts {
		if prompt.Name == "prepare_sale_report" {
			found = true
		}
	}
	if !found {
		t.Fatalf("sale report prompt missing: %+v", prompts.Prompts)
	}
	prompt, err := session.GetPrompt(ctx, &mcp.GetPromptParams{Name: "prepare_sale_report"})
	if err != nil || len(prompt.Messages) != 1 {
		t.Fatalf("sale prompt = %+v, %v", prompt, err)
	}
	text, ok := prompt.Messages[0].Content.(*mcp.TextContent)
	if !ok || !strings.Contains(text.Text, "list_cars") || !strings.Contains(text.Text, "get_ownership_report") {
		t.Fatalf("sale prompt text = %+v", text)
	}
}

func TestMCPOwnershipCompareAndPermissions(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	seedOwnershipFixture(t, db, owner)
	secondCar, err := db.CreateCar(ctx, owner.UserID, "Second car")
	if err != nil {
		t.Fatal(err)
	}
	secondScope, err := db.AuthorizeCar(ctx, owner.UserID, secondCar.ID, store.PermRead)
	if err != nil {
		t.Fatal(err)
	}
	second := db.ForCar(secondScope)
	for _, reading := range []struct {
		date string
		km   int64
	}{{"2024-01-31", 20000}, {"2024-01-30", 19900}, {"2024-02-29", 20100}} {
		if _, _, err := second.CreateReading(ctx, reading.km, reading.date); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := second.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2024-02-02", Category: domain.Wash, Amount: 100000, Source: domain.Manual,
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	session := newOwnershipSession(t, db, owner.UserID, store.MCPRead, nil)
	type args = map[string]any

	got := callOwnershipTool(t, session, "compare_ownership", args{
		"carIds": []int64{int64(owner.CarID), int64(secondCar.ID)}, "month": "2024-02", "period": "month",
	}, false)
	var compare struct {
		Period  string
		Month   string
		HasMore bool
		Items   []struct {
			Car struct {
				ID   int64
				Name string
				Spec string
			}
			OwnershipCost struct {
				TotalKopecks        string
				CostPerKmKopecks    *string
				MarketChangeKopecks *string
			}
			MarketIncluded bool
		}
	}
	if err := json.Unmarshal([]byte(got), &compare); err != nil {
		t.Fatal(err)
	}
	if compare.Period != "month" || compare.Month != "2024-02" || compare.HasMore || len(compare.Items) != 2 ||
		compare.Items[0].Car.Name != "Test car" || compare.Items[0].OwnershipCost.TotalKopecks != "534100" ||
		*compare.Items[0].OwnershipCost.CostPerKmKopecks != "2671" || compare.Items[0].MarketIncluded ||
		compare.Items[1].Car.Name != "Second car" || compare.Items[1].OwnershipCost.TotalKopecks != "100000" ||
		compare.Items[1].OwnershipCost.CostPerKmKopecks == nil || *compare.Items[1].OwnershipCost.CostPerKmKopecks != "1000" {
		t.Fatalf("compare = %s", got)
	}
	assertNoOwnershipSecrets(t, got)

	included := callOwnershipTool(t, session, "compare_ownership", args{
		"carIds": []int64{int64(owner.CarID), int64(secondCar.ID)}, "month": "2024-02", "period": "month", "includeDepreciation": true,
	}, false)
	if !strings.Contains(included, `"totalKopecks":"1534100"`) || !strings.Contains(included, `"marketChangeKopecks":"1000000"`) ||
		!strings.Contains(included, `"marketIncluded":true`) || !strings.Contains(included, `"totalKopecks":"100000"`) {
		t.Fatalf("included compare = %s", included)
	}
	limited := callOwnershipTool(t, session, "compare_ownership", args{"limit": 1, "month": "2024-02", "period": "month"}, false)
	if !strings.Contains(limited, `"hasMore":true`) || strings.Contains(limited, "Second car") || !strings.Contains(limited, "Test car") {
		t.Fatalf("limited compare = %s", limited)
	}
	for _, bad := range []args{
		{"limit": 0}, {"limit": 11}, {"month": "2024-13", "period": "month"}, {"period": "weekly"},
		{"carIds": []int64{0}}, {"carIds": []int64{int64(owner.CarID), int64(owner.CarID)}},
		{"carIds": []int64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}},
		{"carIds": []int64{int64(other.CarID)}, "month": "2024-02", "period": "month"},
	} {
		callOwnershipTool(t, session, "compare_ownership", bad, true)
	}

	grant := store.MCPCarGrant{TokenID: 7, Active: owner.CarID, Cars: []domain.CarID{owner.CarID}}
	grantSession := newOwnershipSession(t, db, owner.UserID, store.MCPRead, &grant)
	granted := callOwnershipTool(t, grantSession, "compare_ownership", args{"month": "2024-02", "period": "month"}, false)
	if strings.Contains(granted, "Second car") || strings.Count(granted, `"name":"`) != 1 || !strings.Contains(granted, "Test car") {
		t.Fatalf("granted compare = %s", granted)
	}
	callOwnershipTool(t, grantSession, "compare_ownership", args{"carIds": []int64{int64(secondCar.ID)}}, true)
	callOwnershipTool(t, grantSession, "get_car_timeline", args{"carId": secondCar.ID, "year": "2024"}, true)
	if got := callOwnershipTool(t, grantSession, "get_ownership_cost", args{"month": "2024-02", "period": "month"}, false); !strings.Contains(got, `"totalKopecks":"534100"`) {
		t.Fatalf("granted default car = %s", got)
	}

	writeSession := newOwnershipSession(t, db, owner.UserID, store.MCPWrite, nil)
	if tools, err := writeSession.ListTools(ctx, nil); err != nil || len(tools.Tools) != 0 {
		t.Fatalf("write-only tools = %+v, %v", tools, err)
	}
	if writeSession.InitializeResult().Capabilities.Prompts != nil {
		t.Fatal("write-only client discovered sale prompt")
	}
	passportSession := newOwnershipSession(t, db, owner.UserID, store.MCPPassport, nil)
	if tools, err := passportSession.ListTools(ctx, nil); err != nil || len(tools.Tools) != 0 {
		t.Fatalf("passport-only tools = %+v, %v", tools, err)
	}
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 9 {
		t.Fatalf("read ownership tools = %+v, %v", tools, err)
	}
	names := map[string]bool{}
	for _, tool := range tools.Tools {
		names[tool.Name] = true
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint || tool.Meta["securitySchemes"] == nil {
			t.Errorf("tool %s lacks read-only metadata", tool.Name)
		}
	}
	for _, name := range []string{
		"get_ownership_cost", "get_cost_per_km", "get_expense_forecast", "get_maintenance_forecast",
		"get_vehicle_health", "get_car_timeline", "get_ownership_report", "compare_ownership", "get_depreciation",
	} {
		if !names[name] {
			t.Errorf("missing ownership tool %s", name)
		}
	}
}

func TestMCPOwnershipFamilyAccess(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, editor := newTestGarage(t)
	seedOwnershipFixture(t, db, owner)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "ownership")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	session := newOwnershipSession(t, db, editor.UserID, store.MCPRead, nil)
	type args = map[string]any
	shared := args{"carId": owner.CarID, "month": "2024-02", "period": "month"}
	if got := callOwnershipTool(t, session, "get_ownership_cost", shared, false); !strings.Contains(got, `"totalKopecks":"534100"`) {
		t.Fatalf("editor ownership cost = %s", got)
	}
	if got := callOwnershipTool(t, session, "get_car_timeline", args{"carId": owner.CarID, "year": "2024"}, false); !strings.Contains(got, `"title":"Замена масла"`) {
		t.Fatalf("editor timeline = %s", got)
	}
	if got := callOwnershipTool(t, session, "compare_ownership", args{"carIds": []int64{int64(owner.CarID)}, "month": "2024-02", "period": "month"}, false); !strings.Contains(got, "Test car") {
		t.Fatalf("editor compare = %s", got)
	}
	if err := db.RemoveFamilyMember(ctx, owner.UserID, editor.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	callOwnershipTool(t, session, "get_ownership_cost", shared, true)
	callOwnershipTool(t, session, "get_car_timeline", args{"carId": owner.CarID, "year": "2024"}, true)
	callOwnershipTool(t, session, "compare_ownership", args{"carIds": []int64{int64(owner.CarID)}, "month": "2024-02", "period": "month"}, true)
}
