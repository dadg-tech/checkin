package garagemcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type bearerTransport string

func (token bearerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+string(token))
	return http.DefaultTransport.RoundTrip(r)
}

const testOwnerTelegramID = 101

func newTestGarage(t *testing.T) (*store.Store, domain.CarScope, domain.CarScope) {
	t.Helper()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "garage.sqlite"))
	createOwner := func(telegramID int64) domain.CarScope {
		t.Helper()
		user, err := db.EnsureUserWithDefaultCar(ctx, telegramID, "Private sender name")
		if err != nil {
			t.Fatal(err)
		}
		if err = db.GrantWhitelist(ctx, telegramID); err != nil {
			t.Fatal(err)
		}
		scope, err := db.ActiveCarScope(ctx, user.ID)
		if err != nil {
			t.Fatal(err)
		}
		return scope
	}
	return db, createOwner(testOwnerTelegramID), createOwner(102)
}

func newScopedTestSession(t *testing.T, db *store.Store, ownerID domain.UserID, scopes store.MCPScopes) *mcp.ClientSession {
	t.Helper()
	ctx := t.Context()
	token, digest := GenerateToken()
	if _, err := db.IssueMCPToken(ctx, ownerID, "test", digest[:], time.Now(), scopes); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewHTTPHandler(db, "", nil))
	t.Cleanup(server.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:   server.URL,
		HTTPClient: &http.Client{Transport: bearerTransport(token)},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func TestMCPReadOnlyDiscoveryAndRenewal(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	if err := db.SetWhitelist(ctx, owner.UserID, false, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveChannelMember(ctx, testOwnerTelegramID, false, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	// Connecting a new client must still allow initialization and discovery.
	session := newScopedTestSession(t, db, owner.UserID, store.MCPRead|store.MCPWrite|store.MCPManage|store.MCPEditCar|store.MCPManageCars)
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) == 0 {
		t.Fatalf("read-only discovery = %+v, err = %v", tools, err)
	}
	for _, tool := range tools.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint || tool.Name == "get_car_passport" {
			t.Errorf("unexpected tool %s", tool.Name)
		}
	}
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "get_car", Arguments: map[string]any{"carId": owner.CarID}})
	if err != nil || result.IsError {
		t.Fatalf("read-only get_car = %+v, err = %v", result, err)
	}
	writeOnly := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	if list, err := writeOnly.ListTools(ctx, nil); err != nil || len(list.Tools) != 0 {
		t.Fatalf("write token gained access while read-only: %+v, err = %v", list, err)
	}
	manageCarsOnly := newScopedTestSession(t, db, owner.UserID, store.MCPManageCars)
	if list, err := manageCarsOnly.ListTools(ctx, nil); err != nil || len(list.Tools) != 0 {
		t.Fatalf("manage_cars token gained access while read-only: %+v, err = %v", list, err)
	}
	if err := db.SaveChannelMember(ctx, testOwnerTelegramID, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	result, err = session.CallTool(ctx, &mcp.CallToolParams{Name: "add_expense", Arguments: map[string]any{
		"idempotencyKey": "after-renewal", "category": "wash", "date": "2024-03-02", "amountKopecks": 1000,
	}})
	if err != nil || result.IsError {
		t.Fatalf("add_expense after renewal = %+v, err = %v", result, err)
	}
}

func TestMCPReadOnlyRejectsMutations(t *testing.T) {
	t.Parallel()
	db, owner, _ := newTestGarage(t)
	token, digest := GenerateToken()
	if _, err := db.IssueMCPToken(t.Context(), owner.UserID, "test", digest[:], time.Now(), store.MCPRead|store.MCPWrite|store.MCPManage|store.MCPEditCar|store.MCPManageCars); err != nil {
		t.Fatal(err)
	}
	handler := NewHTTPHandler(db, "", func(context.Context, domain.UserID) error {
		return domain.ErrAccessReadOnly
	})
	const expense = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_expense","arguments":{"idempotencyKey":"ro","date":"2024-03-02","category":"wash","amountKopecks":1000}}}`
	const reminder = `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_reminder","arguments":{}}}`
	const read = `{"jsonrpc":"2.0","id":3,"method":"tools/list"}`
	requireReadOnly(t, handler, token, expense)
	requireReadOnly(t, handler, token, reminder)
	for _, name := range []string{"update_car", "prepare_car_cover_upload", "initialize_garage", "add_car", "archive_car", "restore_car", "add_tire_changeover",
		"commit_import_expenses", "rollback_import", "attach_file", "delete_attachment", "update_car_passport",
		"update_service_log", "update_odometer_reading", "restore_record", "add_maintenance", "delete_reminder"} {
		requireReadOnly(t, handler, token, strings.Replace(reminder, "create_reminder", name, 1))
	}
	requireReadOnly(t, handler, token, "["+read+","+expense+"]")
	if items, err := db.ForCar(owner).Expenses(t.Context(), "2024-03"); err != nil || len(items) != 0 {
		t.Fatalf("unexpected expenses = %+v, err = %v", items, err)
	}
}

func TestMCPSelectsOnlyCarsOwnedByTokenAccount(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, first, foreign := newTestGarage(t)
	if err := db.GrantWhitelist(ctx, testOwnerTelegramID); err != nil {
		t.Fatal(err)
	}
	second, err := db.CreateCar(ctx, first.UserID, "Second car")
	if err != nil {
		t.Fatal(err)
	}
	session := newScopedTestSession(t, db, first.UserID, store.MCPWrite)

	call := func(carID *domain.CarID) *mcp.CallToolResult {
		t.Helper()
		args := map[string]any{"idempotencyKey": "same-key", "date": "2020-12-10", "category": "fuel", "amountKopecks": 250000}
		if carID != nil {
			args["carId"] = *carID
		}
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "add_expense", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	receipt := func(result *mcp.CallToolResult, wantCreated bool) int64 {
		t.Helper()
		if result.IsError {
			t.Fatalf("tool returned an error: %+v", result.Content)
		}
		body, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		var receipt writeReceipt
		if err := json.Unmarshal(body, &receipt); err != nil || receipt.ID <= 0 || receipt.Created != wantCreated {
			t.Fatalf("unexpected receipt: %s, err = %v", body, err)
		}
		return receipt.ID
	}

	if !call(&foreign.CarID).IsError {
		t.Fatal("tool accepted a foreign car ID")
	}
	firstExpense := receipt(call(nil), true)
	secondExpense := receipt(call(&second.ID), true)
	if firstExpense == secondExpense || receipt(call(&second.ID), false) != secondExpense {
		t.Fatal("the same key must produce one expense per car")
	}
	if err := db.ArchiveCar(ctx, first.UserID, first.CarID); err != nil {
		t.Fatal(err)
	}
	if got := receipt(call(nil), false); got != secondExpense {
		t.Fatalf("default selected expense %d, want %d on the remaining active car", got, secondExpense)
	}
	if got := receipt(call(&first.CarID), false); got != firstExpense {
		t.Fatalf("explicit archived car selected expense %d, want %d", got, firstExpense)
	}
	if err := db.ArchiveCar(ctx, first.UserID, second.ID); err != nil {
		t.Fatal(err)
	}
	if !call(nil).IsError {
		t.Fatal("tool accepted the default car with no active cars")
	}
	expenses, err := db.ForCar(foreign).Expenses(ctx, "2020-12")
	if err != nil || len(expenses) != 0 {
		t.Fatalf("foreign car expenses = %+v, err = %v", expenses, err)
	}
}

func TestMCPFamilyEditorWriteRefreshesOwner(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "family:refresh")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}

	var refreshed atomic.Value
	var ownerCalls atomic.Int32
	refresh := func(_ context.Context, userID domain.UserID) error {
		refreshed.Store(userID)
		if userID == owner.UserID {
			ownerCalls.Add(1)
		}
		return nil
	}
	writable := func(ctx context.Context, userID domain.UserID) error {
		if err := refresh(ctx, userID); err != nil {
			return err
		}
		user, err := db.User(ctx, userID)
		if err != nil {
			return err
		}
		if !user.Access.AllowsWrite() {
			return domain.ErrAccessReadOnly
		}
		return nil
	}
	token, digest := GenerateToken()
	if _, err := db.IssueMCPToken(ctx, other.UserID, "editor", digest[:], time.Now(), store.MCPWrite|store.MCPRead); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewHTTPHandlerWithRefresh(db, "", writable, refresh))
	t.Cleanup(server.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:   server.URL,
		HTTPClient: &http.Client{Transport: bearerTransport(token)},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })

	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "add_expense", Arguments: map[string]any{
		"carId": owner.CarID, "idempotencyKey": "editor-refresh", "date": "2026-12-01", "category": "wash", "amountKopecks": 10000,
	}})
	if err != nil || result.IsError {
		t.Fatalf("editor write = %+v, err = %v", result, err)
	}
	if ownerCalls.Load() != 1 {
		t.Fatalf("owner refreshes = %d, want 1", ownerCalls.Load())
	}
	if got, _ := refreshed.Load().(domain.UserID); got != owner.UserID {
		t.Fatalf("refreshed user = %d, want owner %d", got, owner.UserID)
	}
}

type leftChannelChecker struct {
	ownerCalls atomic.Int32
	ownerTG    int64
}

func (c *leftChannelChecker) Member(_ context.Context, telegramID int64) (bool, error) {
	if telegramID == c.ownerTG {
		c.ownerCalls.Add(1)
		return false, nil
	}
	return true, nil
}

func TestMCPFamilyWriteRefreshesOwnerMembership(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "garage.sqlite"))

	const ownerTG = 301
	const editorTG = 302
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)

	owner, err := db.EnsureUserWithDefaultCar(ctx, ownerTG, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SaveChannelMember(ctx, ownerTG, true, now.UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	ownerCar, err := db.ActiveCarScope(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}

	// Editor has their own write access and joins one of the owner's cars.
	editor, err := db.EnsureUserWithDefaultCar(ctx, editorTG, "Editor")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.GrantWhitelist(ctx, editorTG); err != nil {
		t.Fatal(err)
	}
	invite, _, err := db.CreateFamilyInvite(ctx, owner.ID, ownerCar.CarID, "family:mcp")
	if err != nil {
		t.Fatal(err)
	}
	_, famCode, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, editorTG, "Editor", famCode); err != nil {
		t.Fatal(err)
	}

	other, err := db.CreateCar(ctx, owner.ID, "Private car")
	if err != nil {
		t.Fatal(err)
	}
	session := newScopedTestSession(t, db, editor.ID, store.MCPRead|store.MCPWrite)
	list, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "list_cars", Arguments: map[string]any{}})
	if err != nil || list.IsError {
		t.Fatalf("list_cars = %+v, err = %v", list, err)
	}
	raw, err := json.Marshal(list.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var cars carList
	if err = json.Unmarshal(raw, &cars); err != nil || len(cars.Items) != 2 || cars.Items[1].ID != ownerCar.CarID || cars.Items[1].AccessRole != "editor" {
		t.Fatalf("editor's cars = %s, err = %v", raw, err)
	}
	if cars.Items[1].OwnerDisplayName != "Owner" {
		t.Fatal("missing shared owner in read scope")
	}
	writer := newScopedTestSession(t, db, editor.ID, store.MCPWrite)
	minimal, err := writer.CallTool(ctx, &mcp.CallToolParams{Name: "list_cars", Arguments: map[string]any{}})
	if err != nil || minimal.IsError {
		t.Fatalf("write list_cars=%+v, %v", minimal, err)
	}
	data, err := json.Marshal(minimal.StructuredContent)
	if err != nil || strings.Contains(string(data), "ownerDisplayName") || !strings.Contains(string(data), `"accessRole":"editor"`) {
		t.Fatalf("unexpected write-only response %s", data)
	}
	for tool, args := range map[string]map[string]any{
		"get_car":     {"carId": other.ID},
		"add_expense": {"carId": other.ID, "idempotencyKey": "k1", "date": "2026-12-01", "category": "wash", "amountKopecks": 10000},
	} {
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tool, Arguments: args})
		if err != nil || !result.IsError {
			t.Fatalf("%s on unshared car = %+v, err = %v", tool, result, err)
		}
	}

	checker := &leftChannelChecker{ownerTG: ownerTG}
	gate := access.NewGate(db, access.Config{
		ChatID: 100, TTL: 15 * time.Minute, Checker: checker,
		Now: func() time.Time { return now.Add(20 * time.Minute) },
	})
	handler := NewHTTPHandler(db, "", func(ctx context.Context, id domain.UserID) error {
		if err := gate.EnsureFresh(ctx, id); err != nil {
			return err
		}
		u, err := db.User(ctx, id)
		if err != nil {
			return err
		}
		if !u.Access.AllowsWrite() {
			return domain.ErrAccessReadOnly
		}
		return nil
	})

	token, digest := GenerateToken()
	if _, err := db.IssueMCPToken(ctx, editor.ID, "editor", digest[:], time.Now(), store.MCPWrite|store.MCPRead); err != nil {
		t.Fatal(err)
	}

	body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_expense","arguments":{"carId":%d,"idempotencyKey":"k1","date":"2026-12-01","category":"wash","amountKopecks":10000}}}`, ownerCar.CarID)
	requireReadOnly(t, handler, token, body)
	if checker.ownerCalls.Load() != 1 {
		t.Fatalf("owner checker calls = %d, want 1", checker.ownerCalls.Load())
	}
}

func requireReadOnly(t *testing.T, handler http.Handler, token, body string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/api/v1/mcp", strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:4321"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"code":"READ_ONLY"`) {
		t.Fatalf("got status %d body %s, want 403 READ_ONLY", rec.Code, rec.Body.String())
	}
}

func TestMCPToolConsentAndAppTemplates(t *testing.T) {
	t.Parallel()
	db, owner, _ := newTestGarage(t)
	session := newScopedTestSession(t, db, owner.UserID, store.MCPAll)
	catalog, err := session.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range catalog.Tools {
		scopes := toolScopes(tool.Name)
		want, _ := json.Marshal(oauthMeta(scopes.Names()...)["securitySchemes"])
		got, _ := json.Marshal(tool.Meta["securitySchemes"])
		if string(got) != string(want) {
			t.Errorf("%s consent = %s, want %s", tool.Name, got, want)
		}
		if tool.Annotations == nil || tool.Annotations.ReadOnlyHint != (toolPermission(tool.Name) == store.PermRead) {
			t.Errorf("%s has inconsistent access and annotation", tool.Name)
		}
		if !tool.Annotations.ReadOnlyHint && scopes == store.MCPRead {
			t.Errorf("%s exposed as read", tool.Name)
		}
		if ui, ok := tool.Meta["ui"].(map[string]any); ok && (ui["resourceUri"] != appURI || tool.Meta["openai/outputTemplate"] != appURI) {
			t.Errorf("%s refers to an unknown app", tool.Name)
		}
	}
	for _, scope := range []store.MCPScopes{store.MCPRead, store.MCPPassport, store.MCPImportExpenses, store.MCPAttachments} {
		scoped := newScopedTestSession(t, db, owner.UserID, scope)
		result, err := scoped.ReadResource(t.Context(), &mcp.ReadResourceParams{URI: appURI})
		if err != nil || len(result.Contents) != 1 || result.Contents[0].MIMEType != appMIME || !strings.Contains(result.Contents[0].Text, "ui/initialize") {
			t.Fatalf("garage app unavailable for %s: %v", scope.Names(), err)
		}
	}
}
