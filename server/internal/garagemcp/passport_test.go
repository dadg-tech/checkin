package garagemcp

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func newPassportTestSession(t *testing.T, db *store.Store, userID domain.UserID, grant store.MCPCarGrant, register func(*mcp.Server)) *mcp.ClientSession {
	t.Helper()
	ctx := t.Context()
	a := &adapter{store: db}
	server := mcp.NewServer(&mcp.Implementation{Name: "passport-test", Version: "1"}, nil)
	server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			ctx = context.WithValue(ctx, authenticatedUserKey{}, userID)
			ctx = context.WithValue(ctx, carGrantKey{}, grant)
			ctx = store.WithActor(ctx, userID)
			return next(ctx, method, req)
		}
	})
	register(server)
	ct, st := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ss.Close() })
	client := mcp.NewClient(&mcp.Implementation{Name: "client", Version: "1"}, nil)
	session, err := client.Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	_ = a
	return session
}

func passportCall(t *testing.T, session *mcp.ClientSession, name string, args map[string]any, wantError bool) *mcp.CallToolResult {
	t.Helper()
	result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError != wantError {
		t.Fatalf("%s(%v) isError=%v; result=%+v", name, args, result.IsError, result.Content)
	}
	return result
}

func passportReceipt(t *testing.T, result *mcp.CallToolResult) writeReceipt {
	t.Helper()
	var receipt writeReceipt
	data, err := json.Marshal(result.StructuredContent)
	if err != nil || json.Unmarshal(data, &receipt) != nil {
		t.Fatalf("receipt = %s, err = %v", data, err)
	}
	return receipt
}

func TestMCPPassportToolsDiscoveryAndCalls(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	session := newPassportTestSession(t, db, owner.UserID, store.MCPCarGrant{}, func(s *mcp.Server) {
		a := &adapter{store: db}
		a.registerPassportTool(s)
		a.registerPassportEdits(s)
	})
	list, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		destructive bool
		scope       string
	}{
		"get_car_passport":        {false, `"passport"`},
		"update_car_passport":     {true, `"passport"`},
		"set_ownership_details":   {true, `"passport"`},
		"add_insurance_policy":    {false, `"passport"`},
		"update_insurance_policy": {true, `"passport"`},
	}
	names := map[string]bool{}
	for _, tool := range list.Tools {
		names[tool.Name] = true
		spec, ok := want[tool.Name]
		if !ok {
			t.Fatalf("unexpected tool %s", tool.Name)
		}
		if tool.Annotations == nil || tool.Annotations.ReadOnlyHint != (tool.Name == "get_car_passport") ||
			tool.Annotations.IdempotentHint != (tool.Name != "get_car_passport") ||
			tool.Annotations.DestructiveHint == nil || *tool.Annotations.DestructiveHint != spec.destructive {
			t.Fatalf("unexpected annotations for %s: %+v", tool.Name, tool.Annotations)
		}
		meta, err := json.Marshal(tool.Meta)
		if err != nil || !strings.Contains(string(meta), spec.scope) {
			t.Fatalf("unexpected meta for %s: %s %v", tool.Name, meta, err)
		}
		if tool.Name != "get_car_passport" && !strings.Contains(string(meta), `"edit_passport"`) {
			t.Fatalf("edit tool %s missing edit_passport scope: %s", tool.Name, meta)
		}
	}
	for name := range want {
		if !names[name] {
			t.Fatalf("missing tool %s", name)
		}
	}

	update := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "passport-edit",
		"vin": "wba3b11000a123456", "plate": " А123ВС77 ", "engine": " B48B20 ",
		"engineNumber": " 12345679 ", "trim": " M Sport ", "color": " Синий ",
		"productionDate": "2020-02-29", "country": " Германия ",
	}
	first := passportReceipt(t, passportCall(t, session, "update_car_passport", update, false))
	if !first.Created || first.ID != int64(owner.CarID) {
		t.Fatalf("update_car_passport receipt = %+v", first)
	}
	replay := passportReceipt(t, passportCall(t, session, "update_car_passport", update, false))
	if replay.Created || replay.ID != first.ID {
		t.Fatalf("update_car_passport replay = %+v", replay)
	}
	conflict := map[string]any{"carId": owner.CarID, "idempotencyKey": "passport-edit", "color": "Белый"}
	passportCall(t, session, "update_car_passport", conflict, true)
	passportCall(t, session, "update_car_passport", map[string]any{"carId": other.CarID, "idempotencyKey": "foreign", "color": "Белый"}, true)
	passportCall(t, session, "update_car_passport", map[string]any{"carId": owner.CarID, "idempotencyKey": "bad", "vin": "short"}, true)
	passportCall(t, session, "update_car_passport", map[string]any{"carId": owner.CarID, "idempotencyKey": "empty"}, true)

	ownership := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "ownership",
		"purchaseDate": "2024-03-01", "purchasePriceKopecks": 250000050,
		"initialOdometerKm": 12345, "receivedDate": "2024-03-02",
	}
	own := passportReceipt(t, passportCall(t, session, "set_ownership_details", ownership, false))
	if !own.Created || own.ID != int64(owner.CarID) {
		t.Fatalf("set_ownership_details receipt = %+v", own)
	}
	ownReplay := passportReceipt(t, passportCall(t, session, "set_ownership_details", ownership, false))
	if ownReplay.Created || ownReplay.ID != own.ID {
		t.Fatalf("set_ownership_details replay = %+v", ownReplay)
	}
	passportCall(t, session, "set_ownership_details", map[string]any{"carId": owner.CarID, "idempotencyKey": "ownership", "purchaseDate": "2024-04-01"}, true)
	passportCall(t, session, "set_ownership_details", map[string]any{"carId": owner.CarID, "idempotencyKey": "ownership-bad", "purchaseDate": "2999-01-01"}, true)
	passportCall(t, session, "set_ownership_details", map[string]any{"carId": owner.CarID, "idempotencyKey": "ownership-bad-range", "purchasePriceKopecks": 0}, true)

	addPolicy := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "policy-add",
		"company": "АльфаСтрахование", "policyNumber": "ААА 001", "kind": "osago",
		"startDate": "2025-01-01", "endDate": "2026-01-01", "premiumKopecks": 1200000, "notes": " Основной ",
	}
	added := passportReceipt(t, passportCall(t, session, "add_insurance_policy", addPolicy, false))
	if !added.Created || added.ID <= 0 {
		t.Fatalf("add_insurance_policy receipt = %+v", added)
	}
	addedReplay := passportReceipt(t, passportCall(t, session, "add_insurance_policy", addPolicy, false))
	if addedReplay.Created || addedReplay.ID != added.ID {
		t.Fatalf("add_insurance_policy replay = %+v", addedReplay)
	}
	conflictPolicy := map[string]any{"carId": owner.CarID, "idempotencyKey": "policy-add", "company": "Другая", "policyNumber": "1", "kind": "osago", "startDate": "2025-01-01", "endDate": "2026-01-01"}
	passportCall(t, session, "add_insurance_policy", conflictPolicy, true)
	passportCall(t, session, "add_insurance_policy", map[string]any{"carId": other.CarID, "idempotencyKey": "foreign-policy", "company": "X", "policyNumber": "1", "kind": "osago", "startDate": "2025-01-01", "endDate": "2026-01-01"}, true)
	passportCall(t, session, "add_insurance_policy", map[string]any{"carId": owner.CarID, "idempotencyKey": "bad-kind", "company": "X", "policyNumber": "1", "kind": "green", "startDate": "2025-01-01", "endDate": "2026-01-01"}, true)
	passportCall(t, session, "add_insurance_policy", map[string]any{"carId": owner.CarID, "idempotencyKey": "bad-dates", "company": "X", "policyNumber": "1", "kind": "osago", "startDate": "2025-01-01", "endDate": "2024-01-01"}, true)

	updatePolicy := map[string]any{
		"carId": owner.CarID, "policyId": added.ID, "idempotencyKey": "policy-update",
		"kind": "kasko", "endDate": "2026-06-01", "clearPremium": true, "notes": "",
	}
	updated := passportReceipt(t, passportCall(t, session, "update_insurance_policy", updatePolicy, false))
	if !updated.Created || updated.ID != added.ID {
		t.Fatalf("update_insurance_policy receipt = %+v", updated)
	}
	updatedReplay := passportReceipt(t, passportCall(t, session, "update_insurance_policy", updatePolicy, false))
	if updatedReplay.Created || updatedReplay.ID != added.ID {
		t.Fatalf("update_insurance_policy replay = %+v", updatedReplay)
	}
	passportCall(t, session, "update_insurance_policy", map[string]any{"carId": owner.CarID, "policyId": added.ID, "idempotencyKey": "policy-update", "company": "Другая"}, true)
	passportCall(t, session, "update_insurance_policy", map[string]any{"carId": other.CarID, "policyId": added.ID, "idempotencyKey": "policy-foreign", "notes": "x"}, true)
	passportCall(t, session, "update_insurance_policy", map[string]any{"carId": owner.CarID, "policyId": added.ID, "idempotencyKey": "policy-empty"}, true)
	passportCall(t, session, "update_insurance_policy", map[string]any{"carId": owner.CarID, "policyId": added.ID, "idempotencyKey": "policy-bad-end", "endDate": "2020-01-01"}, true)

	passportResult := passportCall(t, session, "get_car_passport", map[string]any{"carId": owner.CarID}, false)
	raw, err := json.Marshal(passportResult.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var view mcpCarPassport
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatal(err)
	}
	if view.VIN != "WBA3B11000A123456" || view.Plate != "А123ВС77" || view.Engine != "B48B20" ||
		view.EngineNumber != "12345679" || view.Trim != "M Sport" || view.Color != "Синий" ||
		view.ProductionDate != "2020-02-29" || view.Country != "Германия" ||
		view.Ownership.PurchaseDate != "2024-03-01" || view.Ownership.PurchasePriceKopecks == nil ||
		*view.Ownership.PurchasePriceKopecks != "250000050" || view.Ownership.InitialOdometerKm == nil ||
		*view.Ownership.InitialOdometerKm != 12345 || view.Ownership.ReceivedDate != "2024-03-02" ||
		len(view.InsurancePolicies) != 1 || view.InsurancePolicies[0].ID != added.ID ||
		view.InsurancePolicies[0].Kind != domain.InsuranceKASKO || view.InsurancePolicies[0].EndDate != "2026-06-01" ||
		view.InsurancePolicies[0].PremiumKopecks != nil || view.InsurancePolicies[0].Notes != "" {
		t.Fatalf("mcp passport = %+v; raw=%s", view, raw)
	}
	passportCall(t, session, "get_car_passport", map[string]any{"carId": other.CarID}, true)
	otherPassport, err := db.ForCar(other).CarPassport(ctx)
	if err != nil || otherPassport.VIN != "" || otherPassport.Engine != "" || len(otherPassport.InsurancePolicies) != 0 {
		t.Fatalf("foreign car changed: %+v, %v", otherPassport, err)
	}
	if err := db.ArchiveCar(ctx, owner.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	passportCall(t, session, "update_car_passport", map[string]any{"carId": owner.CarID, "idempotencyKey": "archived", "color": "Белый"}, true)
	passportCall(t, session, "add_insurance_policy", map[string]any{"carId": owner.CarID, "idempotencyKey": "archived-policy", "company": "X", "policyNumber": "1", "kind": "osago", "startDate": "2025-01-01", "endDate": "2026-01-01"}, true)
}

func TestMCPPassportOAuthSelectionAndConsent(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	if err := db.GrantWhitelist(ctx, testOwnerTelegramID); err != nil {
		t.Fatal(err)
	}
	second, err := db.CreateCar(ctx, owner.UserID, "Second car")
	if err != nil {
		t.Fatal(err)
	}
	selected := store.MCPCarGrant{TokenID: 1, Cars: []domain.CarID{owner.CarID}, Active: owner.CarID}
	newSession := func(grant store.MCPCarGrant) *mcp.ClientSession {
		return newPassportTestSession(t, db, owner.UserID, grant, func(s *mcp.Server) {
			a := &adapter{store: db}
			a.registerPassportTool(s)
			a.registerPassportEdits(s)
		})
	}
	withoutPassport := newSession(selected)
	for name, args := range map[string]map[string]any{
		"update_car_passport":     {"carId": owner.CarID, "idempotencyKey": "denied", "color": "Белый"},
		"set_ownership_details":   {"carId": owner.CarID, "idempotencyKey": "denied", "purchaseDate": "2024-01-01"},
		"add_insurance_policy":    {"carId": owner.CarID, "idempotencyKey": "denied", "company": "X", "policyNumber": "1", "kind": "osago", "startDate": "2025-01-01", "endDate": "2026-01-01"},
		"update_insurance_policy": {"carId": owner.CarID, "policyId": 1, "idempotencyKey": "denied", "notes": "x"},
	} {
		result := passportCall(t, withoutPassport, name, args, true)
		if !strings.Contains(contentText(result), "passport consent required") {
			t.Fatalf("%s missing passport consent error: %+v", name, result.Content)
		}
		if err := db.GrantWhitelist(ctx, testOwnerTelegramID); err != nil {
			t.Fatal(err)
		}
	}
	withPassport := newSession(store.MCPCarGrant{TokenID: 1, Cars: []domain.CarID{owner.CarID}, Active: owner.CarID, Passport: true})
	passportCall(t, withPassport, "update_car_passport", map[string]any{"carId": second.ID, "idempotencyKey": "unselected", "color": "Белый"}, true)
	passportCall(t, withPassport, "get_car_passport", map[string]any{"carId": second.ID}, true)
	updated := passportReceipt(t, passportCall(t, withPassport, "update_car_passport", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "selected-edit", "color": " Синий ", "plate": "О001ОО77",
	}, false))
	if !updated.Created || updated.ID != int64(owner.CarID) {
		t.Fatalf("selected edit receipt = %+v", updated)
	}
	added := passportReceipt(t, passportCall(t, withPassport, "add_insurance_policy", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "selected-policy", "company": "X", "policyNumber": "1",
		"kind": "osago", "startDate": "2025-01-01", "endDate": "2026-01-01",
	}, false))
	if !added.Created {
		t.Fatalf("selected policy receipt = %+v", added)
	}
	passportCall(t, withPassport, "update_insurance_policy", map[string]any{
		"carId": owner.CarID, "policyId": added.ID, "idempotencyKey": "selected-update", "notes": "ок",
	}, false)
	otherSession := newPassportTestSession(t, db, other.UserID, store.MCPCarGrant{TokenID: 2, Cars: []domain.CarID{owner.CarID}, Active: owner.CarID, Passport: true}, func(s *mcp.Server) {
		a := &adapter{store: db}
		a.registerPassportEdits(s)
	})
	passportCall(t, otherSession, "update_car_passport", map[string]any{"carId": owner.CarID, "idempotencyKey": "other-account", "color": "Белый"}, true)
	saved, err := db.ForCar(owner).CarPassport(ctx)
	if err != nil || saved.Color != "Синий" || saved.Plate != "О001ОО77" || len(saved.InsurancePolicies) != 1 || saved.InsurancePolicies[0].Notes != "ок" {
		t.Fatalf("selected passport = %+v, err=%v", saved, err)
	}
	secondPassport, err := db.ForCar(domain.CarScope{UserID: owner.UserID, CarID: second.ID}).CarPassport(ctx)
	if err != nil || secondPassport.Color != "" || len(secondPassport.InsurancePolicies) != 0 {
		t.Fatalf("unselected car changed: %+v, %v", secondPassport, err)
	}
}

func contentText(result *mcp.CallToolResult) string {
	if len(result.Content) > 0 {
		if text, ok := result.Content[0].(*mcp.TextContent); ok {
			return text.Text
		}
	}
	data, _ := json.Marshal(result.Content)
	return string(data)
}
