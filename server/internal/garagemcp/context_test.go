package garagemcp

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMCPContextDiscovery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	read := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	instructions := read.InitializeResult().Instructions
	for _, part := range []string{"list_cars", "carId", "idempotencyKey", "amountRubles", "amountKopecks", "isFullTank"} {
		if !strings.Contains(instructions, part) {
			t.Errorf("instructions missing %s", part)
		}
	}

	prompts, err := read.ListPrompts(ctx, nil)
	if err != nil || len(prompts.Prompts) != 4 {
		t.Fatalf("prompts = %+v, %v", prompts, err)
	}
	for name, tool := range map[string]string{
		"prepare_service_visit": "prepare_service_visit",
		"analyze_year":          "get_period_analytics",
		"prepare_sale_report":   "get_ownership_report",
		"plan_month":            "get_reminders",
	} {
		if !slices.ContainsFunc(prompts.Prompts, func(p *mcp.Prompt) bool { return p.Name == name && p.Title != "" }) {
			t.Errorf("missing prompt %s", name)
		}
		res, err := read.GetPrompt(ctx, &mcp.GetPromptParams{Name: name})
		if err != nil || len(res.Messages) != 1 || res.Messages[0].Role != "user" {
			t.Fatalf("get prompt %s = %+v, %v", name, res, err)
		}
		text, ok := res.Messages[0].Content.(*mcp.TextContent)
		if !ok || !strings.Contains(text.Text, "list_cars") || !strings.Contains(text.Text, tool) {
			t.Fatalf("prompt %s = %+v", name, text)
		}
	}

	checkTemplates := func(session *mcp.ClientSession, want ...string) {
		t.Helper()
		list, err := session.ListResourceTemplates(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, tmpl := range list.ResourceTemplates {
			if tmpl.MIMEType != "application/json" {
				t.Errorf("template %s has MIME type %s", tmpl.Name, tmpl.MIMEType)
			}
			got = append(got, tmpl.URITemplate)
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("templates = %v, want %v", got, want)
		}
	}
	checkTemplates(read, "checkin://cars/{id}/service-book", "checkin://cars/{id}/summary/{year}")
	passport := newScopedTestSession(t, db, owner.UserID, store.MCPPassport)
	checkTemplates(passport, "checkin://cars/{id}/passport")
	write := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	for _, restricted := range []*mcp.ClientSession{passport, write} {
		if restricted.InitializeResult().Capabilities.Prompts != nil {
			t.Error("client without read scope discovered prompts")
		}
		if _, err := restricted.GetPrompt(ctx, &mcp.GetPromptParams{Name: "plan_month"}); err == nil {
			t.Error("prompt served without read scope")
		}
	}
	if write.InitializeResult().Capabilities.Resources != nil {
		t.Error("write-only client discovered resources")
	}
}

func TestMCPContextResources(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	const vin = "WVWZZZ1JZXW000001"
	if _, err := car.UpdateCar(ctx, nil, func(c *domain.Car) error {
		c.Name, c.Plate = "Test car", "private plate"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveCarPassport(ctx, domain.CarPassport{VIN: vin}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Замена масла",
		WorkInput: domain.WorkInput{DoneDate: "2024-12-31", Amount: new(domain.Kopecks(510001)), OdometerKm: new(int64(40000))},
	}, "oil"); err != nil {
		t.Fatal(err)
	}
	read := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	passport := newScopedTestSession(t, db, owner.UserID, store.MCPPassport)
	both := newScopedTestSession(t, db, owner.UserID, store.MCPRead|store.MCPPassport)
	own := fmt.Sprintf("checkin://cars/%d/", owner.CarID)
	foreign := fmt.Sprintf("checkin://cars/%d/", other.CarID)
	check := func(session *mcp.ClientSession, path string, want ...string) {
		t.Helper()
		uri := own + path
		res, err := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri})
		if err != nil || len(res.Contents) != 1 {
			t.Fatalf("read %s = %+v, %v", uri, res, err)
		}
		if res.CacheScope != "private" {
			t.Errorf("%s has cache scope %q", uri, res.CacheScope)
		}
		content := res.Contents[0]
		if content.URI != uri || content.MIMEType != "application/json" || !json.Valid([]byte(content.Text)) {
			t.Fatalf("invalid JSON resource %+v", content)
		}
		for _, part := range want {
			if !strings.Contains(content.Text, part) {
				t.Errorf("%s missing %s in %s", uri, part, content.Text)
			}
		}
		if path != "passport" && (strings.Contains(content.Text, vin) || strings.Contains(content.Text, "private plate")) {
			t.Errorf("private car fields in %s", uri)
		}
	}
	check(read, "service-book", "Test car", "Замена масла", `"amountKopecks":"510001"`, `"recordedDate":"2024-12-31"`)
	check(read, "summary/2024", `"totalKopecks":"510001"`, `"period":"year"`)
	check(read, "summary/2025", `"totalKopecks":"0"`)
	check(passport, "passport", vin, "private plate")
	check(both, "service-book", "Замена масла")
	check(both, "passport", vin, "private plate")

	deny := func(session *mcp.ClientSession, uri string) {
		t.Helper()
		if res, err := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri}); err == nil || res != nil {
			t.Errorf("unexpected access to %s: %+v, %v", uri, res, err)
		}
	}
	deny(read, own+"passport")
	deny(passport, own+"summary/2024")
	deny(passport, own+"service-book")
	for _, path := range []string{"service-book", "summary/2024", "passport"} {
		deny(both, foreign+path)
	}
	for _, path := range []string{"summary/0000", "summary/24", "summary/2024-01", "summary/2024?x", "passport#x", "service-book/", "service-book/../passport"} {
		deny(both, own+path)
	}
	for _, id := range []string{"0", "-1", "+1", "01", "%31", "9223372036854775808"} {
		deny(both, "checkin://cars/"+id+"/passport")
	}
}

func TestGarageApp(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	for _, scope := range []store.MCPScopes{store.MCPRead, store.MCPWrite} {
		client := newScopedTestSession(t, db, owner.UserID, scope)
		tools, err := client.ListTools(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, tool := range tools.Tools {
			if tool.Meta["securitySchemes"] == nil || tool.InputSchema == nil || tool.OutputSchema == nil {
				t.Errorf("incomplete %s", tool.Name)
			}
			if tool.Meta["openai/outputTemplate"] == appURI {
				n++
			}
		}
		res, err := client.ReadResource(ctx, &mcp.ReadResourceParams{URI: appURI})
		if scope == store.MCPWrite {
			if err == nil || n != 0 {
				t.Fatal("write grant exposed read widget")
			}
			continue
		}
		if err != nil || n != 18 || len(res.Contents) != 1 || res.Contents[0].MIMEType != appMIME || !strings.Contains(res.Contents[0].Text, "ui/initialize") {
			t.Fatalf("widget discovery: %d tools, %v", n, err)
		}
	}
}
