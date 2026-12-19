package garagemcp

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func insightCall(t *testing.T, session *mcp.ClientSession, name string, args map[string]any, wantErr bool) string {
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

func TestMCPInsights(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	if _, err := car.UpdateCar(ctx, nil, func(c *domain.Car) error {
		c.Name, c.Plate = "First car", "secret plate"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveCarPassport(ctx, domain.CarPassport{VIN: "WVWZZZ1JZXW000001"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCar(ctx, owner.UserID, "Second car"); err != nil {
		t.Fatal(err)
	}
	ctx = store.WithActor(ctx, owner.UserID)
	today := domain.Today()
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.DueDate = "Замена масла", new(domain.AddCalendarDays(today, -1))
	if _, err := car.CreateMaintenance(ctx, task, today); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Стук", Severity: domain.SeverityHigh, ReportedDate: today}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateSymptom(ctx, domain.Symptom{
		Date: today, Note: "На кочках", ContentType: "audio/ogg",
		FilePath: fmt.Sprintf("users/%d/cars/%d/symptoms/hidden.ogg", owner.UserID, owner.CarID),
	}, "symptom", "front"); err != nil {
		t.Fatal(err)
	}
	log, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogRepair, Title: "Стойки",
		WorkInput: domain.WorkInput{DoneDate: "2024-02-02", Amount: new(domain.Kopecks(1234500)), OdometerKm: new(int64(81234))},
	}, "log")
	if err != nil {
		t.Fatal(err)
	}
	for i, title := range []string{"По гарантии", "Истекла"} {
		start := today
		if i == 1 {
			start = domain.AddCalendarMonths(today, -24)
		}
		if err := car.SaveWarranty(ctx, fmt.Sprintf("abcdef01-1234-4567-1234-12345678901%d", i), domain.WarrantyInput{ServiceLogID: &log.Log.ID, Title: title, StartDate: start, Months: 12}, today); err != nil {
			t.Fatal(err)
		}
	}
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: today, OdometerKm: 81235}); err != nil {
		t.Fatal(err)
	}
	if err := car.SavePartCandidate(ctx, "abcdef01-1234-4567-1234-123456789012", store.PartCandidateInput{Zone: "engine", Name: "Фильтр", SKU: "SKU001"}); err != nil {
		t.Fatal(err)
	}
	template, _, err := car.CreateInspectionTemplate(ctx, domain.Checklist{Name: "Осмотр", Items: []string{"Свет"}}, "checklist")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateInspection(ctx, template, []int{}, "inspection"); err != nil {
		t.Fatal(err)
	}
	for i, title := range []string{"Отправлено", "Продлить", "Проверить"} {
		id, _, err := car.CreateReminder(ctx, title, domain.AddCalendarDays(today, int64(i)), "reminder:"+title)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			if err := car.MarkReminderSent(ctx, id, domain.Timestamp()); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := car.SaveMarketWatch(ctx, store.MarketWatch{
		Model: market.Model{ID: "test", Make: "BMW", Name: "320"}, Year: 2020, UpdatedAt: time.Now().Add(-48 * time.Hour),
		Months: []market.Point{{Month: "2024-01", PriceKopecks: 9007199254740993, ListingCount: 9}},
	}); err != nil {
		t.Fatal(err)
	}
	session := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	for _, tt := range []struct {
		name string
		want []string
	}{
		{"get_garage_overview", []string{"First car", "Second car", "Замена масла", "Стук", "overdue", "81234"}},
		{"prepare_service_visit", []string{"Стук", "На кочках", "front", "Замена масла", "По гарантии", "Стойки", `"amountKopecks":"1234500"`}},
		{"get_service_map", []string{"front", "Стойки", `"amountKopecks":"1234500"`}},
		{"get_symptoms", []string{"На кочках", "audio/ogg"}},
		{"get_warranties", []string{"По гарантии", "Истекла"}},
		{"get_tires", []string{"summer", "81235"}},
		{"get_inspections", []string{"Осмотр", "Свет"}},
		{"get_parts_plan", []string{"SKU001"}},
		{"get_reminders", []string{"Продлить", "Проверить", domain.AddCalendarDays(today, 1)}},
		{"get_market_valuation", []string{"BMW", `"stale":true`, `"priceKopecks":"9007199254740993"`}},
		{"get_period_analytics", []string{`"months"`, `"previous"`}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := insightCall(t, session, tt.name, map[string]any{}, false)
			for _, part := range tt.want {
				if !strings.Contains(got, part) {
					t.Errorf("%s missing %q", got, part)
				}
			}
			for _, secret := range []string{"WVWZZZ1JZXW000001", "secret plate", "Private sender name", "hidden.ogg", "Отправлено"} {
				if strings.Contains(got, secret) {
					t.Fatalf("leaked %q: %s", secret, got)
				}
			}
			if tt.name == "get_garage_overview" {
				got = insightCall(t, session, tt.name, map[string]any{"offset": 1, "limit": 1}, false)
				if strings.Contains(got, "First car") || !strings.Contains(got, "Second car") {
					t.Fatal(got)
				}
				return
			}
			if tt.name == "prepare_service_visit" && strings.Contains(got, "Истекла") {
				t.Fatal(got)
			}
			insightCall(t, session, tt.name, map[string]any{"carId": other.CarID}, true)
			if tt.name != "get_market_valuation" && tt.name != "get_period_analytics" {
				insightCall(t, session, tt.name, map[string]any{"limit": 101}, true)
			}
		})
	}
	got := insightCall(t, session, "get_reminders", map[string]any{"limit": 1}, false)
	if !strings.Contains(got, `"hasMore":true`) || strings.Contains(got, "Проверить") || !strings.Contains(got, "Продлить") {
		t.Fatal(got)
	}
}

func TestMCPPeriodAnalytics(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	for _, e := range []domain.Expense{
		{Date: "2024-02-29", Category: domain.Wash, Amount: 9007199254740993, Source: domain.Manual},
		{Date: "2024-01-01", Category: domain.Fuel, Amount: 3, Source: domain.Manual},
	} {
		if _, _, err := car.CreateExpenseWithTemplate(ctx, e, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	session := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	type args = map[string]any
	for _, in := range []args{{"month": "2024-02"}, {"from": "2024-02-01", "to": "2024-02-29"}} {
		got := insightCall(t, session, "get_period_analytics", in, false)
		var result struct {
			Months            []struct{ Month, TotalKopecks string }
			Current, Previous struct{ From, To, TotalKopecks string }
			DeltaKopecks      string
		}
		if err := json.Unmarshal([]byte(got), &result); err != nil {
			t.Fatal(err)
		}
		if len(result.Months) != 12 || result.Months[11].Month != "2024-02" || result.Months[11].TotalKopecks != "9007199254740993" ||
			result.Current.To != "2024-02-29" || result.Previous.From != "2024-01-01" ||
			result.Previous.TotalKopecks != "3" || result.DeltaKopecks != "9007199254740990" {
			t.Fatal(got)
		}
	}
	got := insightCall(t, session, "get_period_analytics", args{"month": "2024-02", "compareFrom": "2024-01-01", "compareTo": "2024-01-01", "category": "fuel"}, false)
	if !strings.Contains(got, `"deltaKopecks":"-3"`) || !strings.Contains(got, `"to":"2024-01-01"`) {
		t.Fatal(got)
	}
	for _, in := range []args{
		{"month": "2024-13"}, {"month": "0001-01"}, {"from": "2024-02-01"},
		{"from": "2024-02-02", "to": "2024-02-01"}, {"compareFrom": "2024-01-01"}, {"category": "bad"},
		{"month": "2024-02", "from": "2024-01-01", "to": "2024-01-02"},
	} {
		insightCall(t, session, "get_period_analytics", in, true)
	}
}

func TestMCPInsightsFamilyAccess(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, editor := newTestGarage(t)
	car := db.ForCar(owner)
	if _, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Shared issue", Severity: domain.SeverityLow, ReportedDate: domain.Today()}); err != nil {
		t.Fatal(err)
	}
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "insights")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	session := newScopedTestSession(t, db, editor.UserID, store.MCPRead)
	if got := insightCall(t, session, "get_market_valuation", map[string]any{}, false); got != `{"watch":null}` {
		t.Fatal(got)
	}
	empty := insightCall(t, session, "prepare_service_visit", map[string]any{}, false)
	if !strings.Contains(empty, `"logs":[]`) || strings.Contains(empty, "Shared issue") {
		t.Fatal(empty)
	}
	sharedCar := map[string]any{"carId": owner.CarID}
	if got := insightCall(t, session, "get_garage_overview", map[string]any{}, false); !strings.Contains(got, "Shared issue") {
		t.Fatal(got)
	}
	insightCall(t, session, "get_parts_plan", sharedCar, true)
	if err := db.RemoveFamilyMember(ctx, owner.UserID, editor.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	if got := insightCall(t, session, "get_garage_overview", map[string]any{}, false); strings.Contains(got, "Shared issue") {
		t.Fatal(got)
	}
	insightCall(t, session, "prepare_service_visit", sharedCar, true)
}
