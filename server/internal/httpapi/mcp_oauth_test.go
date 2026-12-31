package httpapi_test

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

const (
	sitesCallback  = "https://checkin.example/oauth/return"
	oauthOrigin    = "https://garage.example"
	oauthResource  = oauthOrigin + mcpEndpoint
	oauthAuthorize = oauthOrigin + "/api/v1/auth/mcp/authorize"
	oauthToken     = oauthOrigin + "/api/v1/oauth/token"
	oauthCallback  = "https://chatgpt.com/connector_platform_oauth_redirect"
)

func oauthGarage(t *testing.T, c auth.Config) http.Handler {
	t.Helper()
	dir := t.TempDir()
	db := storetest.Open(t, dir+"/oauth.sqlite")
	identity := auth.New(db, c)
	t.Cleanup(identity.Close)
	return httpapi.New(db, identity, httpapi.Config{DataDir: dir, PublicURL: oauthOrigin + "/", MCPSitesRedirectURL: sitesCallback})
}

func oauthParams(verifier string) url.Values {
	hash := sha256.Sum256([]byte(verifier))
	return url.Values{"client_id": {"checkin-chatgpt"}, "redirect_uri": {oauthCallback}, "state": {"return&here"}, "response_type": {"code"}, "code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(hash[:])}, "resource": {oauthResource}, "scope": {"read"}}
}

func TestMCPOAuth(t *testing.T) {
	t.Parallel()
	api := oauthGarage(t, devConfig())
	cookie := devLogin(t, api)
	probe := func(token string, expected int) {
		t.Helper()
		w := request(api, "POST", oauthResource, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, nil, "Accept", "application/json, text/event-stream", "Authorization", "Bearer "+token, "MCP-Protocol-Version", "2025-11-25")
		requireStatus(t, w, expected)
		if expected == 401 && !strings.Contains(w.Header().Get("WWW-Authenticate"), oauthOrigin+"/.well-known/oauth-protected-resource/api/v1/mcp") {
			t.Fatal("missing discovery challenge")
		}
		if expected == 200 && (!strings.Contains(w.Body.String(), "get_garage_overview") || strings.Contains(w.Body.String(), "add_expense") || strings.Contains(w.Body.String(), "get_car_passport")) {
			t.Fatal("wrong OAuth permissions")
		}
	}
	probe("", 401)
	for path, needle := range map[string]string{"/.well-known/oauth-protected-resource": oauthResource, "/.well-known/oauth-protected-resource/api/v1/mcp": oauthResource, "/.well-known/oauth-authorization-server": oauthAuthorize} {
		w := request(api, "GET", oauthOrigin+path, "", nil)
		requireStatus(t, w, 200)
		if !strings.Contains(w.Body.String(), needle) {
			t.Fatal(w.Body.String())
		}
	}
	register := func(uri string) *httptest.ResponseRecorder {
		return request(api, "POST", oauthOrigin+"/api/v1/oauth/register", fmt.Sprintf(`{"redirect_uris":[%q],"token_endpoint_auth_method":"none"}`, uri), nil)
	}
	requireStatus(t, register(oauthCallback+"/unexpected"), 400)
	requireStatus(t, register("https://claude.ai/api/mcp/auth_callback"), 400)
	requireStatus(t, register("https://grok.com/connectors-oauth-exchange-code/"), 201)
	requireStatus(t, request(api, "POST", "/api/v1/oauth/token", "", nil), 403)
	if id := response[map[string]any](t, register(oauthCallback), 201)["client_id"]; id != "checkin-chatgpt" {
		t.Fatal(id)
	}
	verifier := strings.Repeat("A", 60)
	q := oauthParams(verifier)
	authorize := func() *httptest.ResponseRecorder {
		return request(api, "GET", oauthAuthorize+"?"+q.Encode(), "", cookie)
	}
	q.Set("redirect_uri", "https://invalid.example")
	requireStatus(t, authorize(), 400)
	q = oauthParams(verifier)
	q.Set("code_challenge_method", "plain")
	if w := authorize(); !strings.Contains(w.Header().Get("Location"), "error=invalid_request") {
		t.Fatal("accepted plain PKCE")
	}
	q = oauthParams(verifier)
	englishParams := oauthParams(verifier)
	englishParams.Set("scope", "read write")
	englishConsent := request(api, "GET", oauthAuthorize+"?"+englishParams.Encode(), "", cookie, "Accept-Language", "en-US")
	requireStatus(t, englishConsent, http.StatusOK)
	for _, label := range []string{`lang="en"`, "Connect ChatGPT to your garage?", "View cars, expenses", "Select at least one car you own", "Permissions for the selected cars", "Allow access", "Cancel", `name="allow_write"`, `name="decision" value="deny"`} {
		if !strings.Contains(englishConsent.Body.String(), label) {
			t.Errorf("missing English consent label or contract field %q", label)
		}
	}
	form := func(path string, v url.Values, c *http.Cookie) *httptest.ResponseRecorder {
		return request(api, "POST", path, v.Encode(), c, "Content-Type", "application/x-www-form-urlencoded")
	}
	decide := func(decision string) string {
		t.Helper()
		page := authorize()
		requireStatus(t, page, 200)
		nonce := regexp.MustCompile(`name="nonce" value="([^"]+)"`).FindStringSubmatch(page.Body.String())
		if len(nonce) != 2 || !strings.Contains(page.Body.String(), "ChatGPT") || !strings.Contains(page.Body.String(), "Смотреть машины") || strings.Contains(page.Body.String(), "удалять расходы") {
			t.Fatal("wrong consent screen")
		}
		v := url.Values{"nonce": {nonce[1]}, "decision": {decision}, "car_1": {"yes"}}
		requireStatus(t, form(oauthAuthorize, v, nil), 400)
		w := form(oauthAuthorize, v, cookie)
		requireStatus(t, w, 303)
		requireStatus(t, form(oauthAuthorize, v, cookie), 400)
		loc, err := w.Result().Location()
		if err != nil || !strings.HasPrefix(loc.String(), oauthCallback+"?") || loc.Query().Get("iss") != oauthOrigin || loc.Query().Get("state") != "return&here" {
			t.Fatal("invalid authorization response")
		}
		if decision == "deny" && loc.Query().Get("error") != "access_denied" {
			t.Fatal("missing denial")
		}
		return loc.Query().Get("code")
	}
	if decide("deny") != "" {
		t.Fatal("code issued despite denial")
	}
	type pair struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Scope   string `json:"scope"`
	}
	for _, revoke := range []string{"code", "refresh", "profile", "client"} {
		code := decide("allow")
		f := url.Values{"grant_type": {"authorization_code"}, "client_id": {"checkin-chatgpt"}, "code": {code}, "code_verifier": {strings.Repeat("B", 60)}, "redirect_uri": {oauthCallback}, "resource": {oauthResource}}
		exchange := func(status int) pair { t.Helper(); return response[pair](t, form(oauthToken, f, nil), status) }
		exchange(400)
		f.Set("code_verifier", verifier)
		f.Set("resource", oauthOrigin+"/other")
		exchange(400)
		f.Set("resource", oauthResource)
		first := exchange(200)
		if first.Scope != "read" || first.Refresh == "" || first.Access == "" {
			t.Fatal("invalid token response")
		}
		f.Set("code_verifier", strings.Repeat("C", 60))
		exchange(400)
		f.Set("code_verifier", verifier)
		codeForm := f
		probe(first.Access, 200)
		probe(first.Refresh, 401)
		list := response[struct{ Items []store.MCPToken }](t, request(api, "GET", tokenEndpoint, "", cookie), 200)
		if len(list.Items) != 1 || list.Items[0].LastUsedAt == nil || list.Items[0].OAuthID != "checkin-chatgpt" {
			t.Fatalf("missing connection or last use: %+v", list)
		}
		f = url.Values{"grant_type": {"refresh_token"}, "client_id": {"checkin-chatgpt"}, "refresh_token": {first.Refresh}, "resource": {oauthResource}}
		next := exchange(200)
		if first.Refresh == next.Refresh || first.Access == next.Access || next.Scope != "read" {
			t.Fatal("rotation failed")
		}
		probe(first.Access, 401)
		probe(next.Access, 200)
		switch revoke {
		case "code":
			requireStatus(t, form(oauthToken, codeForm, nil), 400)
		case "refresh":
			exchange(400)
		case "client":
			values := url.Values{"token": {first.Refresh}, "client_id": {"checkin-grok"}, "resource": {oauthResource}}
			revokeURL := oauthOrigin + "/api/v1/oauth/revoke"
			requireStatus(t, form(revokeURL, values, nil), 200)
			probe(next.Access, 200)
			values.Set("client_id", "checkin-chatgpt")
			for range 2 {
				requireStatus(t, form(revokeURL, values, nil), 200)
			}
		case "profile":
			requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokenEndpoint, list.Items[0].ID), "", cookie), 204)
		}
		probe(next.Access, 401)
		f.Set("refresh_token", next.Refresh)
		exchange(400)
	}
}

func TestMCPOAuthResumesAfterTelegramLogin(t *testing.T) {
	t.Parallel()
	for _, client := range []string{"checkin-chatgpt", "checkin-chatgpt-sites", "checkin-local-49310"} {
		t.Run(client, func(t *testing.T) {
			q := oauthParams(strings.Repeat("a", 50))
			q.Set("client_id", client)
			switch client {
			case "checkin-local-49310":
				q.Set("redirect_uri", "http://127.0.0.1:49310/callback")
				q.Set("scope", "read edit_car")
			case "checkin-chatgpt-sites":
				q.Set("redirect_uri", sitesCallback)
			}
			checkOAuthResume(t, q)
		})
	}
}

func checkOAuthResume(t *testing.T, q url.Values) {
	telegram := mockTelegram(t)
	api := oauthGarage(t, auth.Config{Issuer: telegram.URL, ClientID: mockClientID, ClientSecret: mockClientSecret, RedirectURL: mockCallback})
	start := request(api, "GET", oauthAuthorize+"?"+q.Encode(), "", nil)
	requireStatus(t, start, 302)
	client := telegram.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	provider, err := client.Get(start.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	provider.Body.Close()
	callbackURL, err := provider.Location()
	if err != nil {
		t.Fatal(err)
	}
	callback := request(api, "GET", callbackURL.RequestURI(), "", sessionCookie(t, start))
	requireStatus(t, callback, 302)
	if resume := callback.Header().Get("Location"); oauthOrigin+resume != oauthAuthorize {
		t.Fatalf("Telegram callback redirected to %q, want the authorizer", resume)
	}
	consent := request(api, "GET", oauthAuthorize, "", sessionCookie(t, callback))
	requireStatus(t, consent, 200)
	expected := "ChatGPT"
	if q.Get("scope") == "read edit_car" {
		expected = q.Get("redirect_uri")
		if !strings.Contains(consent.Body.String(), "обложку") {
			t.Fatal("lost edit_car scope")
		}
	}
	if !strings.Contains(consent.Body.String(), expected) {
		t.Fatal("lost authorization request across Telegram login")
	}
}

func TestMCPGrokBotOAuth(t *testing.T) {
	t.Parallel()
	api := oauthGarage(t, devConfig())
	cookie := devLogin(t, api)
	const callback = "https://www.cursor.com/agents/mcp/oauth/callback"
	const loopback = "http://localhost:8787/callback"
	register := func(second string) *httptest.ResponseRecorder {
		return request(api, "POST", oauthOrigin+"/api/v1/oauth/register", fmt.Sprintf(`{"redirect_uris":[%q,%q],"token_endpoint_auth_method":"none"}`, callback, second), nil)
	}
	requireStatus(t, register("https://example.org/callback"), 400)
	client := response[struct {
		ID        string   `json:"client_id"`
		Redirects []string `json:"redirect_uris"`
	}](t, register(loopback), 201)
	if client.ID == "" || len(client.Redirects) != 1 || client.Redirects[0] != callback {
		t.Fatalf("unexpected registration: %+v", client)
	}
	verifier := strings.Repeat("z", 64)
	params := oauthParams(verifier)
	params.Set("client_id", client.ID)
	params.Set("redirect_uri", loopback)
	authorize := func() *httptest.ResponseRecorder {
		return request(api, "GET", oauthAuthorize+"?"+params.Encode(), "", cookie)
	}
	requireStatus(t, authorize(), 400)
	params.Set("redirect_uri", callback)
	params.Set("scope", "read write")
	prompt := authorize()
	requireStatus(t, prompt, 200)
	nonce := regexp.MustCompile(`name="nonce" value="([^"]+)"`).FindStringSubmatch(prompt.Body.String())
	if len(nonce) != 2 || !strings.Contains(prompt.Body.String(), "Grok Bot") || !strings.Contains(prompt.Body.String(), "добавлять расходы") {
		t.Fatal("wrong grant")
	}
	post := func(path string, values url.Values, c *http.Cookie) *httptest.ResponseRecorder {
		return request(api, "POST", path, values.Encode(), c, "Content-Type", "application/x-www-form-urlencoded")
	}
	decision := post(oauthAuthorize, url.Values{"nonce": {nonce[1]}, "decision": {"allow"}, "car_1": {"yes"}, "allow_write": {"yes"}}, cookie)
	requireStatus(t, decision, 303)
	loc, err := decision.Result().Location()
	if err != nil || !strings.HasPrefix(loc.String(), callback+"?") {
		t.Fatal("wrong callback")
	}
	exchange := url.Values{"client_id": {client.ID}, "redirect_uri": {callback}, "resource": {oauthResource}, "grant_type": {"authorization_code"}, "code": {loc.Query().Get("code")}, "code_verifier": {verifier}}
	pair := response[map[string]any](t, post(oauthToken, exchange, nil), 200)
	token, ok := pair["access_token"].(string)
	if !ok {
		t.Fatal("missing access token")
	}
	result := garageRPC(t, api, token, "tools/call", map[string]any{"name": "get_garage_overview", "arguments": map[string]any{}})
	if result.Error != nil || result.Result.IsError {
		t.Fatal("failed to read garage with Grok Bot grant")
	}
	denied := garageRPC(t, api, token, "tools/call", map[string]any{"name": "delete_expense", "arguments": map[string]any{}})
	if denied.Error == nil || denied.Error.Code != -32602 {
		t.Fatal("Grok Bot unexpectedly got deletion access")
	}
}

func TestMCPOAuthCodexLoopback(t *testing.T) {
	t.Parallel()
	api := oauthGarage(t, devConfig())
	cookie := devLogin(t, api)
	const callback = "http://127.0.0.1:57641/callback"
	const other = "http://127.0.0.1:57642/callback"
	register := func(uri string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"client_name":"Codex","application_type":"native","redirect_uris":[%q],"token_endpoint_auth_method":"none","scope":"read write edit_expenses edit_car"}`, uri)
		return request(api, "POST", oauthOrigin+"/api/v1/oauth/register", body, nil)
	}
	for _, uri := range []string{
		"http://localhost:8787/callback", "http://127.0.0.1/callback", "http://127.0.0.1:0/callback",
		"http://127.0.0.1:65536/callback", "http://127.0.0.1:01234/callback",
		"http://127.0.0.1.example:57641/callback", "http://127.0.0.1:57641@example.org/callback",
		"http://127.0.0.2:57641/callback", callback + "/", callback + "?next=x", callback + "#x",
	} {
		requireStatus(t, register(uri), 400)
	}
	mixed := fmt.Sprintf(`{"redirect_uris":[%q,"http://localhost:8787/callback"]}`, callback)
	requireStatus(t, request(api, "POST", oauthOrigin+"/api/v1/oauth/register", mixed, nil), 400)
	type registration struct {
		ID   string   `json:"client_id"`
		URIs []string `json:"redirect_uris"`
	}
	client := response[registration](t, register(callback), 201)
	second := response[registration](t, register(other), 201)
	if client.ID == "" || client.ID == second.ID || len(client.URIs) != 1 || client.URIs[0] != callback {
		t.Fatalf("invalid loopback registration: %+v", client)
	}
	verifier := strings.Repeat("x", 43)
	q := oauthParams(verifier)
	q.Set("client_id", client.ID)
	q.Set("redirect_uri", other)
	authorize := func() *httptest.ResponseRecorder {
		return request(api, "GET", oauthAuthorize+"?"+q.Encode(), "", cookie)
	}
	requireStatus(t, authorize(), 400)
	q.Set("redirect_uri", callback)
	q.Del("scope")
	page := authorize()
	requireStatus(t, page, 200)
	if !strings.Contains(page.Body.String(), "Смотреть машины") || strings.Contains(page.Body.String(), "добавлять расходы") {
		t.Fatal("registration scopes changed the default grant")
	}
	q.Set("scope", "read write edit_expenses edit_car")
	page = authorize()
	requireStatus(t, page, 200)
	nonce := regexp.MustCompile(`name="nonce" value="([^"]+)"`).FindStringSubmatch(page.Body.String())
	if len(nonce) != 2 || !strings.Contains(page.Body.String(), callback) || !strings.Contains(page.Body.String(), "удалять расходы") {
		t.Fatal("missing local callback or permission on consent page")
	}
	post := func(path string, values url.Values, c *http.Cookie) *httptest.ResponseRecorder {
		return request(api, "POST", path, values.Encode(), c, "Content-Type", "application/x-www-form-urlencoded")
	}
	decision := post(oauthAuthorize, url.Values{"nonce": {nonce[1]}, "decision": {"allow"}, "car_1": {"yes"}, "allow_write": {"yes"}, "allow_edit_expenses": {"yes"}, "allow_edit_car": {"yes"}}, cookie)
	requireStatus(t, decision, 303)
	loc, err := decision.Result().Location()
	if err != nil || !strings.HasPrefix(loc.String(), callback+"?") || loc.Query().Get("iss") != oauthOrigin || loc.Query().Get("state") != q.Get("state") {
		t.Fatal("wrong loopback redirect")
	}
	form := url.Values{"grant_type": {"authorization_code"}, "client_id": {client.ID}, "redirect_uri": {other}, "code": {loc.Query().Get("code")}, "code_verifier": {verifier}, "resource": {oauthResource}}
	requireStatus(t, post(oauthToken, form, nil), 400)
	form.Set("client_id", second.ID)
	requireStatus(t, post(oauthToken, form, nil), 400)
	form.Set("client_id", client.ID)
	form.Set("redirect_uri", callback)
	type tokens struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}
	pair := response[tokens](t, post(oauthToken, form, nil), 200)
	refresh := url.Values{"grant_type": {"refresh_token"}, "client_id": {client.ID}, "refresh_token": {pair.Refresh}, "resource": {oauthResource}}
	next := response[tokens](t, post(oauthToken, refresh, nil), 200)
	tools := garageRPC(t, api, next.Access, "tools/list", struct{}{})
	names := map[string]bool{}
	for _, tool := range tools.Result.Tools {
		names[tool.Name] = true
	}
	if !names["update_car"] || !names["prepare_car_cover_upload"] || !names["get_expenses"] || !names["add_expense"] || !names["update_expense"] || !names["delete_expense"] || names["create_reminder"] || names["get_car_passport"] {
		t.Fatal("unexpected tools after loopback login and refresh")
	}
}

func TestSiteOAuthPermissions(t *testing.T) {
	t.Parallel()
	api := oauthGarage(t, devConfig())
	q := oauthParams(strings.Repeat("a", 50))
	q.Set("client_id", "checkin-chatgpt-sites")
	check := func() *httptest.ResponseRecorder { return request(api, "GET", oauthAuthorize+"?"+q.Encode(), "", nil) }
	requireStatus(t, check(), 400)
	q.Set("redirect_uri", sitesCallback)
	for _, scope := range []string{"read write", "write", "read edit_car", "read manage_cars", "read write manage_cars", "read write edit_car manage", "read write edit_car manage_cars manage", "read passport", "read edit_expenses"} {
		q.Set("scope", scope)
		if !strings.Contains(check().Header().Get("Location"), "error=invalid_scope") {
			t.Fatalf("Sites accepted %q", scope)
		}
	}
	cookie := devLogin(t, api)
	for _, scope := range []string{"read", "read write edit_car", "read write edit_car manage_cars"} {
		q.Set("scope", scope)
		w := request(api, "GET", oauthAuthorize+"?"+q.Encode(), "", cookie)
		requireStatus(t, w, 200)
		if strings.Contains(w.Body.String(), "Менять название") != (scope != "read") {
			t.Fatalf("wrong edit consent for %q", scope)
		}
		if strings.Contains(w.Body.String(), "Настраивать новый гараж") != (scope == "read write edit_car manage_cars") {
			t.Fatalf("wrong manage_cars consent for %q", scope)
		}
	}
}

func TestMCPOAuthStaleConsent(t *testing.T) {
	t.Parallel()
	api := oauthGarage(t, devConfig())
	cookie := devLogin(t, api)
	const form = "nonce=stale-form&decision=allow"
	for _, accept := range []string{"application/json", "*/*", "text/html"} {
		result := request(api, "POST", oauthAuthorize, form, cookie, "Content-Type", "application/x-www-form-urlencoded", "Accept", accept, "Accept-Language", "en")
		requireStatus(t, result, http.StatusBadRequest)
		body := result.Body.String()
		if accept == "text/html" {
			if !strings.Contains(body, "request has expired") || !strings.Contains(body, "10 minutes") ||
				strings.Contains(body, "stale-form") || strings.Contains(body, "invalid_request") || strings.Contains(body, "<form") {
				t.Fatal("browser needs restart instructions without the stale request")
			}
		} else if strings.TrimSpace(body) != `{"error":"invalid_request"}` {
			t.Fatal("machine-facing consent error changed")
		}
	}
}

func TestMCPOAuthConsentLimits(t *testing.T) {
	t.Parallel()
	api := oauthGarage(t, devConfig())
	cookie := devLogin(t, api)
	verifier := strings.Repeat("V", 64)
	q := oauthParams(verifier)
	q.Set("scope", "read passport")
	get := func() *httptest.ResponseRecorder {
		return request(api, "GET", oauthAuthorize+"?"+q.Encode(), "", cookie)
	}
	if !strings.Contains(get().Header().Get("Location"), "error=invalid_scope") {
		t.Fatal("hosted client could request passport access")
	}
	q.Set("client_id", "checkin-local-48123")
	q.Set("redirect_uri", "http://127.0.0.1:48123/callback")
	post := func(path string, form url.Values, c *http.Cookie) *httptest.ResponseRecorder {
		return request(api, "POST", path, form.Encode(), c, "Content-Type", "application/x-www-form-urlencoded")
	}
	decide := func(fields ...string) url.Values {
		t.Helper()
		page := get()
		requireStatus(t, page, 200)
		nonce := regexp.MustCompile(`name="nonce" value="([^"]+)"`).FindStringSubmatch(page.Body.String())
		if len(nonce) != 2 || !strings.Contains(page.Body.String(), `name="car_1"`) {
			t.Fatal("missing vehicle choice")
		}
		form := url.Values{"nonce": {nonce[1]}, "decision": {"allow"}}
		for _, field := range fields {
			form.Set(field, "yes")
		}
		w := post(oauthAuthorize, form, cookie)
		requireStatus(t, w, 303)
		loc, err := w.Result().Location()
		if err != nil {
			t.Fatal(err)
		}
		return loc.Query()
	}
	for _, fields := range [][]string{{"allow_passport"}, {"car_1"}, {"car_1", "car_999", "allow_passport"}} {
		if got := decide(fields...); got.Get("error") != "access_denied" || got.Has("code") {
			t.Fatalf("accepted incomplete consent %v", fields)
		}
	}
	requireStatus(t, request(api, "POST", carsPath+"/1/archive", "", cookie), 204)
	requireStatus(t, request(api, "POST", carsPath, `{"name":"Выбрана"}`, cookie), 201)
	page := get()
	requireStatus(t, page, 200)
	body := page.Body.String()
	if !strings.Contains(body, `name="car_2"`) || !strings.Contains(body, `href="#cars"`) || !strings.Contains(body, `value="deny" formnovalidate`) {
		t.Fatal("multi-car consent must offer vehicle selection and cancellation")
	}
	nonce := regexp.MustCompile(`name="nonce" value="([^"]+)"`).FindStringSubmatch(body)
	if len(nonce) != 2 {
		t.Fatal("missing consent form")
	}
	cancel := post(oauthAuthorize, url.Values{"nonce": {nonce[1]}, "decision": {"deny"}}, cookie)
	requireStatus(t, cancel, http.StatusSeeOther)
	if !strings.Contains(cancel.Header().Get("Location"), "error=access_denied") {
		t.Fatal("cancel without a car did not decline access")
	}
	if got := decide("allow_passport"); got.Get("error") != "access_denied" || got.Has("code") {
		t.Fatal("multi-car consent accepted an empty selection")
	}
	q.Set("scope", "read passport edit_car manage_cars")
	if got := decide("car_2", "allow_passport", "allow_edit_car"); got.Get("error") != "access_denied" {
		t.Fatal("accepted missing garage management consent")
	}
	code := decide("car_2", "allow_passport", "allow_edit_car", "allow_manage_cars").Get("code")
	form := url.Values{"grant_type": {"authorization_code"}, "client_id": {q.Get("client_id")}, "redirect_uri": {q.Get("redirect_uri")}, "code_verifier": {verifier}, "code": {code}, "resource": {oauthResource}}
	type pair struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}
	first := response[pair](t, post(oauthToken, form, nil), 200)
	next := response[pair](t, post(oauthToken, url.Values{"grant_type": {"refresh_token"}, "client_id": {q.Get("client_id")}, "refresh_token": {first.Refresh}, "resource": {oauthResource}}, nil), 200)
	call := func(name string, args map[string]any) toolReply {
		return garageRPC(t, api, next.Access, "tools/call", map[string]any{"name": name, "arguments": args})
	}
	for _, name := range []string{"list_cars", "get_garage_overview"} {
		items := call(name, map[string]any{}).Result.Receipt.Items
		if len(items) != 1 || items[0].ID != 2 {
			t.Fatalf("%s returned %+v", name, items)
		}
	}
	if got := call("get_car", map[string]any{}); got.Result.Receipt.ID != 2 {
		t.Fatal("omitted ID did not resolve to selected car")
	}
	for _, name := range []string{"get_car", "get_car_passport", "restore_car"} {
		if !call(name, map[string]any{"carId": 1}).Result.IsError {
			t.Fatalf("%s allowed unselected car", name)
		}
	}
	for _, id := range []int{1, 2} {
		reply := garageRPC(t, api, next.Access, "resources/read", map[string]any{"uri": fmt.Sprintf("checkin://cars/%d/passport", id)})
		if (reply.Error == nil) != (id == 2) {
			t.Fatalf("unexpected passport resource access for %d", id)
		}
	}
}
