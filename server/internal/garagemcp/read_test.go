package garagemcp

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMCPReadTools(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	if _, err := car.UpdateCar(ctx, nil, func(c *domain.Car) error {
		c.Name, c.Spec, c.Plate = "Test car", "1.5T", "private plate"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	const vin = "WVWZZZ1JZXW000001"
	if err := car.SaveCarPassport(ctx, domain.CarPassport{VIN: vin, Items: []domain.CarPassportItem{{Key: "Масло", Value: "5W-30"}}}); err != nil {
		t.Fatal(err)
	}
	for _, e := range []domain.Expense{
		{Date: "2024-05-01", Category: domain.Wash, Amount: 9007199254740993, Source: domain.Manual},
		{Date: "2024-05-05", Category: domain.Fuel, Amount: 240000, LitersML: new(int64(40000)), OdometerKm: new(int64(50000)), IsFullTank: true, Source: domain.Manual},
		{Date: "2024-05-10", Category: domain.Fuel, Amount: 244000, LitersML: new(int64(40000)), OdometerKm: new(int64(50500)), IsFullTank: true, Source: domain.Manual},
	} {
		if _, _, err := car.CreateExpenseWithTemplate(ctx, e, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.DueOdometerKm, task.ExpectedAmountKopecks = "Замена масла", new(int64(51000)), new(domain.Kopecks(540000))
	task, err := car.CreateMaintenance(ctx, task, "2024-05-10")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: task.Title, MaintenanceItemID: &task.ID,
		WorkInput: domain.WorkInput{DoneDate: "2024-04-01", Amount: new(domain.Kopecks(510001))},
	}, "service-log"); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Дворники", Severity: domain.SeverityLow, ReportedDate: "2024-05-10"}); err != nil {
		t.Fatal(err)
	}

	session := newScopedTestSession(t, db, owner.UserID, store.MCPRead|store.MCPPassport)
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 33 {
		t.Fatalf("tool discovery: %+v, %v", tools, err)
	}
	for _, tool := range tools.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("tool %s lacks read-only hint", tool.Name)
		}
	}
	type args = map[string]any
	call := func(t *testing.T, name string, in args, wantError bool) string {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: in})
		if err != nil {
			t.Fatal(err)
		}
		if result.IsError != wantError {
			t.Fatalf("unexpected tool result for %s %v: %+v", name, in, result.Content)
		}
		data, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	for _, tt := range []struct {
		name string
		in   args
		want []string
	}{
		{"list_cars", args{}, []string{`"name":"Test car"`}},
		{"search_bmw", args{"query": "g28 320li"}, []string{`"engine":"B48"`, `"market":"Китай"`}},
		{"search_bmw", args{"query": "e60 530d"}, []string{`"engine":"M57"`, `"market":"ECE"`}},
		{"search_bmw", args{"query": "f15 xdrive30d"}, []string{`"engine":"N57"`, `"gearbox":"8-ст. АКПП"`}},
		{"get_car", args{}, []string{`"spec":"1.5T"`, `"odometerKm":50500`}},
		{"get_summary", args{"month": "2024-05"}, []string{`"totalKopecks":"9007199255224993"`, `"entryCount":3`, `"totalLiters":80`}},
		{"get_expenses", args{"category": "fuel", "limit": 1}, []string{`"hasMore":true`, `"amountKopecks":"244000"`, `"litersMl":40000`}},
		{"get_maintenance", args{}, []string{`"title":"Замена масла"`, `"kmRemaining":500`, `"lastAmountKopecks":"510001"`, `"expectedAmountKopecks":"540000"`}},
		{"get_service_history", args{"query": "МАСЛ", "from": "2024-04-01", "to": "2024-04-01"}, []string{`"title":"Замена масла"`, `"amountKopecks":"510001"`}},
		{"get_fuel_stats", args{"from": "2024-05-10", "to": "2024-05-10"}, []string{`"litersPer100Km":8`, `"pricePerLiterKopecks":"6100"`}},
		{"get_issues", args{"status": "open"}, []string{`"title":"Дворники"`}},
		{"get_car_passport", args{}, []string{vin, "private plate", "5W-30"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := call(t, tt.name, tt.in, false)
			for _, part := range tt.want {
				if !strings.Contains(got, part) {
					t.Errorf("%s missing %q", got, part)
				}
			}
			if strings.Contains(got, "Private sender name") || (tt.name != "get_car_passport" && (strings.Contains(got, "private plate") || strings.Contains(got, vin) || strings.Contains(got, "5W-30"))) {
				t.Fatalf("private data exposed: %s", got)
			}
			if tt.name == "search_bmw" {
				return // Catalog lookup takes no personal car identifier.
			}
			if tt.name == "list_cars" {
				if strings.Count(got, `"id":`) != 1 {
					t.Fatal(got)
				}
				return
			}
			tt.in["carId"] = other.CarID
			call(t, tt.name, tt.in, true)
			tt.in["carId"] = owner.CarID
			if explicit := call(t, tt.name, tt.in, false); explicit != got {
				t.Fatalf("explicit car %s, default %s", explicit, got)
			}
		})
	}
	for _, tt := range []struct {
		name string
		in   args
	}{
		{"get_expenses", args{"category": "unknown"}},
		{"get_expenses", args{"from": "2024-02-30"}},
		{"get_service_history", args{"from": "2024-03-01", "to": "2024-02-29"}},
		{"get_summary", args{"period": "weekly"}},
		{"get_summary", args{"month": "2024-13"}},
		{"get_issues", args{"status": "maybe"}},
		{"get_fuel_stats", args{"limit": 101}},
		{"get_maintenance", args{"limit": 0}},
		{"get_car", args{"carId": 0}},
	} {
		call(t, tt.name, tt.in, true)
	}
	if got := call(t, "get_expenses", args{"from": "2024-05-01", "to": "2024-05-01"}, false); !strings.Contains(got, `"amountKopecks":"9007199254740993"`) || strings.Contains(got, "fuel") {
		t.Fatal(got)
	}
	if got := call(t, "get_service_history", args{"query": "Дворники"}, false); !strings.Contains(got, `"items":[]`) {
		t.Fatal(got)
	}
}

func TestMCPReadEmptyHistoryAndLargeTotals(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueOdometerKm = "Масло", new(int64(50_000))
	if _, err := car.CreateMaintenance(ctx, item, domain.Today()); err != nil {
		t.Fatal(err)
	}

	session := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	read := func(name string) string {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: map[string]any{}})
		if err != nil || result.IsError {
			t.Fatalf("%s = %+v, %v", name, result, err)
		}
		data, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	for _, name := range []string{"get_expenses", "get_service_history", "get_issues"} {
		if got := read(name); !strings.Contains(got, `"items":[]`) || !strings.Contains(got, `"hasMore":false`) {
			t.Fatalf("empty %s: %s", name, got)
		}
	}
	if got := read("get_fuel_stats"); !strings.Contains(got, `"lastPricePerLiterKopecks":null`) || !strings.Contains(got, `"prices":[]`) {
		t.Fatal(got)
	}
	if got := read("get_maintenance"); !strings.Contains(got, `"kmRemaining":null`) || !strings.Contains(got, `"dueOdometerKm":50000`) {
		t.Fatalf("remaining distance without an odometer reading: %s", got)
	}
	if got := read("get_summary"); !strings.Contains(got, `"totalKopecks":"0"`) || !strings.Contains(got, `"costPerKmKopecks":null`) {
		t.Fatal(got)
	}
	for range 2 {
		expense := domain.Expense{Date: domain.Today(), Category: domain.Other, Amount: 9_000_000_000_000_000_000, Source: domain.Manual}
		if _, _, err := car.CreateExpenseWithTemplate(ctx, expense, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	if got := read("get_summary"); strings.Count(got, `"totalKopecks":"18000000000000000000"`) != 2 {
		t.Fatalf("expected exact total and category total above int64: %s", got)
	}
}

func TestMCPBMWCatalogIsSixColumnSortedTSV(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("bmw.tsv")
	if err != nil {
		t.Fatal(err)
	}
	content := string(data)
	if !strings.HasSuffix(content, "\n") {
		t.Fatal("bmw.tsv must end with a newline")
	}
	lines := strings.Split(strings.TrimSuffix(content, "\n"), "\n")
	if len(lines) == 0 {
		t.Fatal("bmw.tsv is empty")
	}
	for i, line := range lines {
		cells := strings.Split(line, "\t")
		if len(cells) != 6 {
			t.Fatalf("line %d: got %d columns, want 6", i+1, len(cells))
		}
		for _, cell := range cells {
			if strings.ContainsAny(cell, "\r") {
				t.Fatalf("line %d has a malformed cell: %q", i+1, line)
			}
		}
		if i > 0 && line <= lines[i-1] {
			t.Fatalf("line %d is not strictly sorted: %q after %q", i+1, line, lines[i-1])
		}
	}
}
