package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const mcpEndpoint = "/api/v1/mcp"
const tokenEndpoint = "/api/v1/settings/mcp-tokens"

type issuedToken struct {
	Token string         `json:"token"`
	Item  store.MCPToken `json:"item"`
}

func TestMCPTokenLifecycle(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	cookie := devLogin(t, garage.handler)
	for _, method := range []string{"GET", "POST", "DELETE"} {
		path := tokenEndpoint
		if method == "DELETE" {
			path += "/1"
		}
		requireStatus(t, request(garage.handler, method, path, "", nil), http.StatusUnauthorized)
	}
	requireStatus(t, request(garage.handler, "POST", tokenEndpoint, `{"name":"foreign"}`, cookie,
		"Origin", "https://other.example", "Sec-Fetch-Site", "cross-site"), http.StatusForbidden)
	for _, name := range []string{"  ", strings.Repeat("я", 81)} {
		body, _ := json.Marshal(map[string]string{"name": name})
		requireStatus(t, request(garage.handler, "POST", tokenEndpoint, string(body), cookie), http.StatusBadRequest)
	}
	issuedResponse := request(garage.handler, "POST", tokenEndpoint, `{"name":"  Терминал  "}`, cookie)
	issued := response[issuedToken](t, issuedResponse, http.StatusCreated)
	if issuedResponse.Header().Get("Cache-Control") != "no-store" || issued.Item.Name != "Терминал" ||
		issued.Item.ExpiresAt.Sub(issued.Item.CreatedAt) != 90*24*time.Hour || issued.Token == "" {
		t.Fatal("issue response did not contain one secret and the expected metadata")
	}
	listed := request(garage.handler, "GET", tokenEndpoint, "", cookie)
	if !strings.Contains(listed.Body.String(), "Терминал") || strings.Contains(listed.Body.String(), issued.Token) {
		t.Fatal("token list did not preserve metadata without its secret")
	}
	requireStatus(t, request(garage.handler, "GET", tokenEndpoint, "", nil, "Authorization", "Bearer "+issued.Token), http.StatusUnauthorized)
	requireStatus(t, request(garage.handler, "GET", "/api/v1/cars/1", "", nil, "Authorization", "Bearer "+issued.Token), http.StatusUnauthorized)

	probe := func(handler http.Handler, token, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "https://garage.example"+mcpEndpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		r.AddCookie(cookie)
		r.Header.Set("Accept", "application/json, text/event-stream")
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	for _, token := range []string{"", "invalid", "ckm_" + strings.Repeat("0", 64)} {
		w := probe(garage.handler, token, "")
		requireStatus(t, w, http.StatusUnauthorized)
		if !strings.HasPrefix(w.Header().Get("WWW-Authenticate"), "Bearer") {
			t.Fatal("missing bearer challenge")
		}
	}
	requireStatus(t, probe(garage.handler, issued.Token, "https://garage.example"), http.StatusForbidden)
	requireStatus(t, probe(garage.handler, issued.Token, ""), http.StatusOK)

	other := loginAs(t, garage.handler, ownerID+1)
	foreignList := response[struct{ Items []store.MCPToken }](t, request(garage.handler, "GET", tokenEndpoint, "", other), http.StatusOK)
	if foreignList.Items == nil || len(foreignList.Items) != 0 {
		t.Fatalf("other account received MCP tokens: %+v", foreignList.Items)
	}
	revokedPath := tokenEndpoint + "/" + strconv.FormatInt(issued.Item.ID, 10)
	requireStatus(t, request(garage.handler, "DELETE", revokedPath, "", other), http.StatusNoContent)
	requireStatus(t, probe(garage.handler, issued.Token, ""), http.StatusOK)
	for range 2 {
		requireStatus(t, request(garage.handler, "DELETE", revokedPath, "", cookie), http.StatusNoContent)
	}
	requireStatus(t, probe(garage.handler, issued.Token, ""), http.StatusUnauthorized)

	var tokens []string
	for _, name := range []string{"first", "second"} {
		tokens = append(tokens, response[issuedToken](t, request(garage.handler, "POST", tokenEndpoint, `{"name":"`+name+`"}`, cookie), http.StatusCreated).Token)
	}
	foreign := response[issuedToken](t, request(garage.handler, "POST", tokenEndpoint, `{"name":"other"}`, other), http.StatusCreated)
	for range 2 {
		requireStatus(t, request(garage.handler, "DELETE", tokenEndpoint, "", cookie), http.StatusNoContent)
	}
	for _, token := range tokens {
		requireStatus(t, probe(garage.handler, token, ""), http.StatusUnauthorized)
	}
	requireStatus(t, probe(garage.handler, foreign.Token, ""), http.StatusOK)
	requireStatus(t, request(garage.handler, "GET", tokenEndpoint, "", cookie), http.StatusOK)

	expired := response[issuedToken](t, request(garage.handler, "POST", tokenEndpoint, `{"name":"expired"}`, cookie), http.StatusCreated)
	if _, err := garage.db.DB.ExecContext(t.Context(), `UPDATE mcp_tokens SET expires_at = ? WHERE id = ?`, time.Now().Unix(), expired.Item.ID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, probe(garage.handler, expired.Token, ""), http.StatusUnauthorized)
	empty := response[struct{ Items []store.MCPToken }](t, request(garage.handler, "GET", tokenEndpoint, "", cookie), http.StatusOK)
	if empty.Items == nil || len(empty.Items) != 0 {
		t.Fatal("revoked or expired tokens still listed")
	}
}

type bearerTransport struct{ token string }

func (b bearerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	r.Host = "garage.example"
	return http.DefaultTransport.RoundTrip(r)
}

func TestMCPWriteToolsPersistAndDeduplicate(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	issued := response[issuedToken](t, request(garage.handler, "POST", tokenEndpoint, `{"name":"MCP client"}`, cookie), http.StatusCreated)
	server := httptest.NewServer(garage.handler)
	t.Cleanup(server.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1"}, nil)
	session, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint:   server.URL + mcpEndpoint,
		HTTPClient: &http.Client{Transport: bearerTransport{issued.Token}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	tools, err := session.ListTools(t.Context(), nil)
	if err != nil || len(tools.Tools) != 6 {
		t.Fatalf("tool discovery: %v, %v", tools, err)
	}

	cases := []struct {
		name, dateField, field string
		args                   map[string]any
		changed                any
	}{
		{"add_expense", "date", "amountKopecks", map[string]any{"category": "fuel", "amountKopecks": 149990, "litersMl": 24000}, 149991},
		{"add_service_log", "doneDate", "title", map[string]any{"kind": "service", "title": "Масло", "amountKopecks": 500000}, "Фильтр"},
		{"add_odometer_reading", "recordedDate", "odometerKm", map[string]any{"odometerKm": 84117}, 84118},
		{"add_open_issue", "reportedDate", "title", map[string]any{"title": "Скрип", "severity": "low"}, "Вибрация"},
		{"add_tire_changeover", "date", "season", map[string]any{"carId": 1, "season": "winter", "odometerKm": 83000}, "summer"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			call := func() *mcp.CallToolResult {
				out, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: c.name, Arguments: c.args})
				if err != nil {
					t.Fatal(err)
				}
				return out
			}
			c.args[c.dateField] = "2020-12-10"
			if out := call(); !out.IsError {
				t.Fatal("tool accepted missing idempotency key")
			}
			c.args["idempotencyKey"] = "test-operation"
			c.args[c.dateField] = "2999-12-10"
			if out := call(); !out.IsError {
				t.Fatal("tool accepted a future date")
			}
			c.args[c.dateField] = "2020-12-10"

			check := func(out *mcp.CallToolResult, created bool) int64 {
				t.Helper()
				if out.IsError {
					t.Fatalf("tool returned an error: %+v", out.Content)
				}
				encoded, err := json.Marshal(out.StructuredContent)
				if err != nil {
					t.Fatal(err)
				}
				var result map[string]json.RawMessage
				if err := json.Unmarshal(encoded, &result); err != nil {
					t.Fatal(err)
				}
				var id int64
				if err := json.Unmarshal(result["id"], &id); err != nil || id <= 0 ||
					len(result) != 2 || string(result["created"]) != strconv.FormatBool(created) {
					t.Fatalf("expected only an ID and created flag, got %s", encoded)
				}
				return id
			}
			original := check(call(), true)
			if replayed := check(call(), false); original != replayed {
				t.Fatalf("replayed a different record: %d, %d", original, replayed)
			}
			c.args[c.field] = c.changed
			if out := call(); !out.IsError {
				t.Fatal("tool accepted reuse of the same key with different data")
			}
		})
	}

	checks := []struct {
		path string
		want []string
	}{
		{"/expenses?month=2020-12", []string{`"amountKopecks":149990`, `"amountKopecks":500000`}},
		{"/service-logs", []string{`"title":"Масло"`}},
		{"/odometer", []string{`"odometerKm":84117`}},
		{"/issues", []string{`"title":"Скрип"`}},
	}
	for _, c := range checks {
		w := request(garage.handler, "GET", "/api/v1/cars/1"+c.path, "", cookie)
		requireStatus(t, w, http.StatusOK)
		var list struct{ Items []json.RawMessage }
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || len(list.Items) != len(c.want) {
			t.Fatalf("wrong number of records for %s: %s", c.path, w.Body)
		}
		for _, value := range c.want {
			if !strings.Contains(w.Body.String(), value) {
				t.Fatalf("missing %s in %s", value, w.Body)
			}
		}
	}
	tires := response[domain.Tires](t, request(garage.handler, "GET", "/api/v1/cars/1/tires", "", cookie), http.StatusOK)
	if len(tires.Changeovers) != 1 || tires.Changeovers[0].TireChangeoverInput != (domain.TireChangeoverInput{
		Season: domain.WinterTires, Date: "2020-12-10", OdometerKm: 83000,
	}) {
		t.Fatalf("unexpected tire history: %+v", tires.Changeovers)
	}
	car := response[testCar](t, request(garage.handler, "GET", "/api/v1/cars/1", "", cookie), http.StatusOK)
	if car.OdometerKm != 84117 {
		t.Fatalf("tire changeover changed current odometer: %d", car.OdometerKm)
	}

	path := tokenEndpoint + "/" + strconv.FormatInt(issued.Item.ID, 10)
	requireStatus(t, request(garage.handler, "DELETE", path, "", cookie), http.StatusNoContent)
	r, err := http.NewRequestWithContext(t.Context(), "GET", server.URL+mcpEndpoint, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := (&http.Client{Transport: bearerTransport{issued.Token}}).Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("revoked token still reached MCP: %d %s", resp.StatusCode, body)
	}
}

func TestMCPTireChangeoverMatchesExistingHistory(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	invites, err := store.NewInvitations(garage.db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(garage.db, devConfig())
	t.Cleanup(identity.Close)
	api := httpapi.New(garage.db, identity, httpapi.Config{DataDir: dir, Invitations: invites})
	owner, editor := devLogin(t, api), loginAs(t, api, ownerID+1)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/tires"
	requireStatus(t, request(api, "POST", path+"/changeovers", `{"season":"winter","date":"2024-11-01","odometerKm":39000}`, owner), http.StatusNoContent)
	before := response[domain.Tires](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(before.Changeovers) != 1 {
		t.Fatalf("unexpected initial tire history: %+v", before.Changeovers)
	}
	invite := issueFamily(t, api, owner, carID, "tire-history")
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", `{"code":"`+invite.URL+`"}`, editor), http.StatusNoContent)
	issue := func(cookie *http.Cookie) string {
		return response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"tire client"}`, cookie), http.StatusCreated).Token
	}
	ownerToken, editorToken := issue(owner), issue(editor)
	call := func(token string, args map[string]any) toolReply {
		t.Helper()
		return garageRPC(t, api, token, "tools/call", map[string]any{"name": "add_tire_changeover", "arguments": args})
	}
	args := map[string]any{"carId": carID, "idempotencyKey": "existing", "season": "winter", "date": "2024-11-01", "odometerKm": 39000}
	got := call(ownerToken, args)
	if got.Result.IsError || got.Result.Receipt.Created || got.Result.Receipt.ID != before.Changeovers[0].ID {
		t.Fatalf("existing HTTP entry was not reused: %+v", got)
	}
	args["idempotencyKey"] = "next"
	args["date"] = "2025-04-01"
	args["season"] = "summer"
	args["odometerKm"] = 38000
	if got := call(ownerToken, args); !got.Result.IsError {
		t.Fatalf("accepted a reading below an earlier changeover: %+v", got)
	}
	args["odometerKm"] = 41000
	if got := call(editorToken, args); !got.Result.IsError {
		t.Fatalf("family editor could record an owner's changeover: %+v", got)
	}
	requireStatus(t, request(api, "POST", carPath(carID)+"/archive", "", owner), http.StatusNoContent)
	if got := call(ownerToken, args); !got.Result.IsError {
		t.Fatalf("archived car accepted a changeover: %+v", got)
	}
	after := response[domain.Tires](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(after.Changeovers) != 1 || after.Changeovers[0] != before.Changeovers[0] {
		t.Fatalf("unexpected tire history after rejected writes: %+v", after.Changeovers)
	}
}
