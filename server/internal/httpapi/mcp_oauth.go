package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"html/template"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/readerlanguage"
	"checkin/server/internal/store"
)

// mcpOAuthStore is the OAuth persistence port. It intentionally excludes
// unrelated garage mutations.
type mcpOAuthStore interface {
	Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error)
	ExchangeMCPCode(ctx context.Context, code []byte, challenge, name string, next store.MCPCredentials, now time.Time) (store.MCPScopes, error)
	RevokeMCPOAuth(ctx context.Context, client string, digest []byte) error
	RotateMCPToken(ctx context.Context, previous []byte, next store.MCPCredentials, now time.Time) (store.MCPRotation, error)
	SaveMCPCode(ctx context.Context, id domain.UserID, digest []byte, client, challenge string, scopes store.MCPScopes, cars []domain.CarID, now time.Time) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

type mcpOAuth struct {
	*authAPI
	store         mcpOAuthStore
	issuer        string
	sitesRedirect string
}

const authorizePath = prefix + "/auth/mcp/authorize"

// Public clients use PKCE. Register only exact, known callback URLs. Registration
// never trusts a client-supplied display name or downloads client metadata.
type mcpClient struct{ Name, Redirect string }

const sitesClient = "checkin-chatgpt-sites"

var mcpClients = map[string]mcpClient{
	"checkin-grok":         {"Grok", "https://grok.com/connectors-oauth-exchange-code/"},
	"checkin-grok-bot":     {"Grok Bot", "https://www.cursor.com/agents/mcp/oauth/callback"},
	"checkin-grok-bot-web": {"Grok Bot", "https://www.cursor.com/bot/mcp/oauth/callback"},
	"checkin-chatgpt":      {"ChatGPT", "https://chatgpt.com/connector_platform_oauth_redirect"},
}

// Codex picks a fresh loopback port at login. Bind it to the public ID so
// authorization, code exchange and refresh all use the same registration.
const localClientPrefix = "checkin-local-"
const localCallbackPrefix = "http://127.0.0.1:"

func (o mcpOAuth) lookupMCPClient(id string) (mcpClient, bool) {
	if id == sitesClient {
		return mcpClient{"Check-in в ChatGPT", o.sitesRedirect}, o.sitesRedirect != ""
	}
	port, local := strings.CutPrefix(id, localClientPrefix)
	if !local {
		client, ok := mcpClients[id]
		return client, ok
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 || strconv.FormatUint(n, 10) != port {
		return mcpClient{}, false
	}
	return mcpClient{"Локальное приложение", localCallbackPrefix + port + "/callback"}, true
}

func (o mcpOAuth) registeredMCPClient(redirects []string) string {
	callback := redirects[0]
	if len(redirects) == 1 {
		if o.sitesRedirect != "" && callback == o.sitesRedirect {
			return sitesClient
		}
		if rest, ok := strings.CutPrefix(callback, localCallbackPrefix); ok {
			if port, ok := strings.CutSuffix(rest, "/callback"); ok {
				return localClientPrefix + port
			}
		}
	} else {
		// Grok Bot also requests a desktop URL. Grant only the cloud callback.
		const desktop = "http://localhost:8787/callback"
		if callback == desktop {
			callback = redirects[1]
		} else if redirects[1] != desktop {
			return ""
		}
	}
	for id, client := range mcpClients {
		if callback == client.Redirect && (len(redirects) == 1 || client.Name == "Grok Bot") {
			return id
		}
	}
	return ""
}

func mcpIssuer(publicURL string) string {
	u, err := url.Parse(publicURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return ""
	}
	return "https://" + u.Host
}

func (o mcpOAuth) resource() string { return o.issuer + prefix + "/mcp" }

func (o mcpOAuth) publicEndpoints() http.Handler {
	mux := http.NewServeMux()
	metadata := func(w http.ResponseWriter, r *http.Request) {
		sendJSON(w, 200, map[string]any{"resource": o.resource(), "authorization_servers": []string{o.issuer}, "scopes_supported": []string{"read"}})
	}
	mux.HandleFunc("GET /.well-known/oauth-protected-resource", metadata)
	mux.HandleFunc("GET /.well-known/oauth-protected-resource/api/v1/mcp", metadata)
	mux.HandleFunc("GET /.well-known/oauth-authorization-server", func(w http.ResponseWriter, r *http.Request) {
		sendJSON(w, 200, map[string]any{
			"issuer": o.issuer,
			"authorization_response_iss_parameter_supported": true,
			"authorization_endpoint":                         o.issuer + authorizePath,
			"registration_endpoint":                          o.issuer + prefix + "/oauth/register",
			"revocation_endpoint":                            o.issuer + prefix + "/oauth/revoke",
			"revocation_endpoint_auth_methods_supported":     []string{"none"},
			"token_endpoint":                                 o.issuer + prefix + "/oauth/token",
			"token_endpoint_auth_methods_supported":          []string{"none"},
			"response_types_supported":                       []string{"code"},
			"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
			"code_challenge_methods_supported":               []string{"S256"},
			"scopes_supported":                               store.MCPAll.Names(),
		})
	})
	register(mux, prefix+"/oauth/register", route{"POST", o.registerClient})
	register(mux, prefix+"/oauth/token", route{"POST", o.token})
	register(mux, prefix+"/oauth/revoke", route{"POST", o.revoke})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		mux.ServeHTTP(w, r)
	})
}

func oauthError(w http.ResponseWriter, code string) {
	sendJSON(w, http.StatusBadRequest, map[string]string{"error": code})
}

func (o mcpOAuth) registerClient(w http.ResponseWriter, r *http.Request) {
	var registration struct {
		Redirects  []string `json:"redirect_uris"`
		AuthMethod string   `json:"token_endpoint_auth_method"`
	}
	if err := json.NewDecoder(r.Body).Decode(&registration); err != nil || len(registration.Redirects) == 0 || len(registration.Redirects) > 2 || (registration.AuthMethod != "" && registration.AuthMethod != "none") {
		oauthError(w, "invalid_client_metadata")
		return
	}
	id := o.registeredMCPClient(registration.Redirects)
	client, ok := o.lookupMCPClient(id)
	if !ok {
		oauthError(w, "invalid_redirect_uri")
		return
	}
	sendJSON(w, http.StatusCreated, map[string]any{
		"client_id": id, "client_name": client.Name,
		"redirect_uris":              []string{client.Redirect},
		"token_endpoint_auth_method": "none",
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
	})
}

func uniqueValues(v url.Values) bool {
	for _, values := range v {
		if len(values) != 1 {
			return false
		}
	}
	return true
}

func oauthForm(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if typ != "application/x-www-form-urlencoded" || r.URL.RawQuery != "" || r.ParseForm() != nil || !uniqueValues(r.PostForm) {
		oauthError(w, "invalid_request")
		return false
	}
	return true
}

func (o mcpOAuth) secretDigest(secret string) []byte {
	sum := garagemcp.OAuthDigest(o.resource(), secret)
	return sum[:]
}

var verifierPattern = regexp.MustCompile(`^[a-zA-Z0-9._~-]{43,128}$`)

func (o mcpOAuth) revoke(w http.ResponseWriter, r *http.Request) {
	if !oauthForm(w, r) {
		return
	}
	f := r.PostForm
	id := f.Get("client_id")
	_, known := o.lookupMCPClient(id)
	if (!known && id != sitesClient) || r.Header.Get("Authorization") != "" || f.Has("client_secret") {
		oauthError(w, "invalid_client")
		return
	}
	if f.Has("resource") && f.Get("resource") != o.resource() {
		oauthError(w, "invalid_target")
		return
	}
	if f.Get("token") == "" {
		oauthError(w, "invalid_request")
		return
	}
	if err := o.store.RevokeMCPOAuth(r.Context(), id, o.secretDigest(f.Get("token"))); err != nil {
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (o mcpOAuth) token(w http.ResponseWriter, r *http.Request) {
	if !oauthForm(w, r) {
		return
	}
	f := r.PostForm
	clientID := f.Get("client_id")
	client, ok := o.lookupMCPClient(clientID)
	if !ok || r.Header.Get("Authorization") != "" || f.Has("client_secret") {
		oauthError(w, "invalid_client")
		return
	}
	if f.Get("resource") != o.resource() {
		oauthError(w, "invalid_target")
		return
	}
	access, digest := garagemcp.GenerateOAuthToken(o.resource())
	refresh := "ckr_" + rand.Text() + rand.Text()
	next := store.MCPCredentials{Client: clientID, Access: digest[:], Refresh: o.secretDigest(refresh)}
	expiresIn := int64(store.MCPAccessLifetime.Seconds())
	var scopes store.MCPScopes
	var err error
	switch f.Get("grant_type") {
	case "authorization_code":
		verifier := f.Get("code_verifier")
		if !verifierPattern.MatchString(verifier) || f.Get("redirect_uri") != client.Redirect || f.Get("code") == "" {
			oauthError(w, "invalid_grant")
			return
		}
		hash := sha256.Sum256([]byte(verifier))
		scopes, err = o.store.ExchangeMCPCode(r.Context(), o.secretDigest(f.Get("code")), base64.RawURLEncoding.EncodeToString(hash[:]), "OAuth · "+client.Name, next, time.Now())
	case "refresh_token":
		if f.Get("refresh_token") == "" || f.Has("scope") {
			oauthError(w, "invalid_request")
			return
		}
		var rotation store.MCPRotation
		rotation, err = o.store.RotateMCPToken(r.Context(), o.secretDigest(f.Get("refresh_token")), next, time.Now())
		scopes, expiresIn = rotation.Scopes, rotation.ExpiresIn
	default:
		oauthError(w, "unsupported_grant_type")
		return
	}
	if errors.Is(err, store.ErrNotFound) {
		oauthError(w, "invalid_grant")
		return
	}
	if err != nil {
		internalError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, map[string]any{
		"access_token": access, "token_type": "Bearer", "expires_in": expiresIn,
		"refresh_token": refresh, "scope": strings.Join(scopes.Names(), " "), "resource": o.resource(),
	})
}

var grantLabels = map[string][2]string{
	"import_expenses": {"Проверять выписки, добавлять расходы списком и откатывать свои импорты", "Review statements, add expenses in bulk, and undo their own imports"},
	"attachments":     {"Загружать, просматривать, прикреплять, удалять и восстанавливать вложения", "Upload, view, attach, delete, and restore attachments"},
	"edit_records":    {"Исправлять работы и пробег, удалять работы, смотреть историю изменений и восстанавливать записи", "Edit service and mileage records, delete service records, view edit history, and restore records"},
	"manage_records":  {"Менять шины, напоминания, ТО, неисправности, запчасти, гарантии, осмотры и симптомы", "Update tyres, reminders, maintenance, issues, parts, warranties, inspections, and symptoms"},
	"read":            {"Смотреть машины, расходы, работы, проблемы, дневник симптомов, сезонные смены шин, гарантии, напоминания и аналитику", "View cars, expenses, service records, issues, symptoms, seasonal tyre changes, warranties, reminders, and analytics"},
	"write":           {"Видеть список машин и добавлять расходы, работы, пробег, проблемы и сезонные переобувки", "View the car list and add expenses, service records, mileage, issues, and seasonal tyre changes"},
	"passport":        {"Читать паспорт, VIN и данные страховки", "Read the vehicle passport, VIN, and insurance information"},
	"edit_passport":   {"Менять структурированный паспорт, данные владения и страховые полисы вместе с правом чтения паспорта", "Edit the vehicle passport, ownership details, and insurance policies with permission to read the passport"},
	"manage":          {"Завершать и переносить ТО, закрывать проблемы и создавать напоминания", "Complete and reschedule maintenance, close issues, and create reminders"},
	"edit_car":        {"Менять название, версию и обложку. Для изменения госномера, VIN и полей паспорта нужен отдельный доступ к паспорту", "Edit the name, version, and cover. A separate passport permission is required to edit the plate, VIN, or passport details"},
	"manage_cars":     {"Настраивать новый гараж, добавлять машины и получать к ним доступ, переносить их в архив и возвращать из архива. Удаление машин недоступно", "Set up a new garage, add and access cars, and archive or restore them. Cars cannot be deleted"},
	"edit_expenses":   {"Исправлять и удалять расходы", "Edit and delete expenses"},
}

var grantPage = template.Must(template.New("consent").Parse(`<!doctype html>
<html lang="{{.Language}}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{printf ($.Language.Text "Подключение %s к Чек-ину" "Connect %s to Check-in") .Client}}</title>
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:17px/1.45 system-ui;max-width:26rem;margin:8vh auto;padding:0 20px;overflow-wrap:anywhere}h1{font-size:1.6rem;line-height:1.18}fieldset{border:0;padding:0;margin:1rem 0;min-width:0}legend{font-weight:600}label{display:block;padding:.625rem 0}input{width:1.15rem;height:1.15rem;vertical-align:middle}button,.choose-car{display:block;margin:10px 0;padding:14px;border-radius:14px;border:0;font:inherit;width:100%;cursor:pointer;box-sizing:border-box;text-align:center}button:first-of-type,.choose-car{background:#1255cf;color:white}
.choose-car{display:none}
form:has(.choose-car):not(:has(#cars input:checked)) button[value="allow"]{display:none}
form:not(:has(#cars input:checked)) .choose-car{display:block}
#cars:target{outline:2px solid currentColor;outline-offset:4px}
</style>
<main><p>{{$.Language.Text "Чек-ин" "Check-in"}} · {{.User}}</p><h1>{{printf ($.Language.Text "Подключить %s к гаражу?" "Connect %s to your garage?") .Client}}</h1>
{{with .LocalCallback}}<p>{{$.Language.Text "Разрешайте доступ, только если сами начали подключение на этом устройстве. Адрес возврата —" "Allow access only if you started connecting on this device. Return address:"}} <code>{{.}}</code>.</p>{{end}}
<form method="post" action="/api/v1/auth/mcp/authorize"><input type="hidden" name="nonce" value="{{.Nonce}}">
<fieldset id="cars" tabindex="-1"><legend>{{$.Language.Text "Выберите хотя бы одну свою машину" "Select at least one car you own"}}</legend><small>{{$.Language.Text "Машины, которыми с вами поделились, сюда не входят." "Cars shared with you are excluded."}}</small>
{{range .Cars}}<label><input type="checkbox" name="car_{{.ID}}" value="yes"{{if eq (len $.Cars) 1}} required{{end}}> {{.Name}} · {{$.Language.Text "№" "No. "}}{{.ID}}{{if .ArchivedAt}} {{$.Language.Text "(в архиве)" "(archived)"}}{{end}}</label>{{else}}<p>{{$.Language.Text "Сначала добавьте машину в Чек-ине." "Add a car in Check-in first."}}</p>{{end}}
</fieldset>
<fieldset><legend>{{$.Language.Text "Разрешения для выбранных машин" "Permissions for the selected cars"}}</legend>
{{range .Permissions}}{{if eq .Name "read"}}<p>{{.Label}}</p>{{else}}<label><input type="checkbox" required name="allow_{{.Name}}" value="yes"> {{.Label}}</label>{{end}}{{end}}
</fieldset>
<p>{{$.Language.Text "Через 90 дней нужно будет войти заново. Отозвать доступ можно в профиле в разделе «Помощники в чате»." "You will need to sign in again after 90 days. You can revoke access under Chat assistants in your profile."}}</p>
{{if gt (len .Cars) 1}}<a class="choose-car" href="#cars">{{$.Language.Text "Выберите хотя бы одну машину" "Select at least one car"}}</a>{{end}}
<button name="decision" value="allow"{{if not .Cars}} disabled{{end}}>{{$.Language.Text "Разрешить доступ" "Allow access"}}</button><button name="decision" value="deny" formnovalidate>{{$.Language.Text "Отмена" "Cancel"}}</button></form></main></html>`))

func allowedMCPScopes(client string, scopes store.MCPScopes) bool {
	switch client {
	case sitesClient:
		if scopes == store.MCPRead {
			return true
		}
		return scopes&store.MCPSiteScopes == store.MCPSiteScopes &&
			(scopes&store.MCPManage != 0) == (scopes&store.MCPManageRecords != 0)
	case "checkin-grok", "checkin-grok-bot", "checkin-grok-bot-web", "checkin-chatgpt":
		return scopes&^(store.MCPRead|store.MCPWrite) == 0
	default:
		return strings.HasPrefix(client, localClientPrefix)
	}
}

type mcpPermission struct{ Name, Label string }

func (o mcpOAuth) authorize(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	sessions := o.auth.Sessions
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	if o.issuer == "" {
		http.NotFound(w, r)
		return
	}
	raw := r.URL.RawQuery
	if r.Method == http.MethodPost {
		if !oauthForm(w, r) {
			return
		}
		if nonce := sessions.GetString(ctx, "mcp.nonce"); nonce == "" || r.PostForm.Get("nonce") != nonce || time.Now().Unix() >= sessions.GetInt64(ctx, "mcp.expiry") {
			expiredConsent(w, r)
			return
		}
		sessions.Remove(ctx, "mcp.nonce")
		raw = sessions.PopString(ctx, "mcp.request")
	} else if raw == "" {
		raw = sessions.PopString(ctx, "mcp.resume")
	}
	q, err := url.ParseQuery(raw)
	client, known := o.lookupMCPClient(q.Get("client_id"))
	if err != nil || len(raw) > 8192 || !uniqueValues(q) || !known || q.Get("redirect_uri") != client.Redirect {
		oauthError(w, "invalid_request")
		return
	}
	result := url.Values{"iss": {o.issuer}}
	if q.Has("state") {
		result.Set("state", q.Get("state"))
	}
	redirect := func(key, value string) {
		result.Set(key, value)
		http.Redirect(w, r, client.Redirect+"?"+result.Encode(), http.StatusSeeOther)
	}
	challenge, err := base64.RawURLEncoding.Strict().DecodeString(q.Get("code_challenge"))
	if q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || err != nil || len(challenge) != sha256.Size || len(q.Get("code_challenge")) != 43 {
		redirect("error", "invalid_request")
		return
	}
	if q.Get("resource") != o.resource() {
		redirect("error", "invalid_target")
		return
	}
	scope := q.Get("scope")
	if scope == "" {
		scope = "read"
	}
	scopes, err := store.ParseMCPScopes(strings.Fields(scope))
	if err != nil || !allowedMCPScopes(q.Get("client_id"), scopes) {
		redirect("error", "invalid_scope")
		return
	}
	userID := o.auth.UserID(ctx)
	if userID == 0 || !o.auth.Fresh(ctx) {
		if r.Method != http.MethodGet {
			expiredConsent(w, r)
			return
		}
		location, err := o.auth.StartTelegram(ctx)
		if err != nil {
			o.authError(w, r, err)
			return
		}
		sessions.Put(ctx, "oidc.mcp", raw)
		sessions.Put(ctx, "oidc.launchQuery", "mcp=1")
		http.Redirect(w, r, location, http.StatusFound)
		return
	}
	if r.Method == http.MethodPost {
		if r.PostForm.Get("decision") != "allow" {
			redirect("error", "access_denied")
			return
		}
		if err := o.ensureWritable(ctx, userID); err != nil {
			handleError(w, r, err)
			return
		}
		for _, name := range scopes.Names() {
			if name != "read" && r.PostForm.Get("allow_"+name) != "yes" {
				redirect("error", "access_denied")
				return
			}
		}
		shown := sessions.PopString(ctx, "mcp.cars")
		var selected []domain.CarID
		for field, values := range r.PostForm {
			rawID, isCar := strings.CutPrefix(field, "car_")
			if !isCar {
				continue
			}
			id, err := strconv.ParseInt(rawID, 10, 64)
			if err != nil || values[0] != "yes" || !strings.Contains(shown, ","+rawID+",") {
				redirect("error", "access_denied")
				return
			}
			selected = append(selected, domain.CarID(id))
		}
		code := "ckc_" + rand.Text() + rand.Text()
		if err := o.store.SaveMCPCode(ctx, userID, o.secretDigest(code), q.Get("client_id"), q.Get("code_challenge"), scopes, selected, time.Now()); errors.Is(err, store.ErrNotFound) {
			redirect("error", "access_denied")
			return
		} else if err != nil {
			internalError(w, r, err)
			return
		}
		redirect("code", code)
		return
	}
	user, err := o.store.User(ctx, userID)
	if err != nil {
		internalError(w, r, err)
		return
	}
	cars, err := o.store.Cars(ctx, userID)
	if err != nil {
		internalError(w, r, err)
		return
	}
	owned := cars[:0]
	var ids []string
	for _, car := range cars {
		if car.IsOwner() {
			owned = append(owned, car)
			ids = append(ids, strconv.FormatInt(int64(car.ID), 10))
		}
	}
	sessions.Put(ctx, "mcp.cars", ","+strings.Join(ids, ",")+",")
	nonce := rand.Text()
	sessions.Put(ctx, "mcp.nonce", nonce)
	sessions.Put(ctx, "mcp.expiry", time.Now().Add(10*time.Minute).Unix())
	sessions.Put(ctx, "mcp.request", raw)
	lang := readerLanguage(w, r, "")
	var labels []mcpPermission
	for _, name := range scopes.Names() {
		label := grantLabels[name]
		labels = append(labels, mcpPermission{name, lang.Text(label[0], label[1])})
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	var localCallback string
	if strings.HasPrefix(q.Get("client_id"), localClientPrefix) {
		localCallback = client.Redirect
	}
	_ = grantPage.Execute(w, struct {
		Client, User, Nonce, LocalCallback string
		Language                           readerlanguage.Language
		Permissions                        []mcpPermission
		Cars                               []domain.CarOption
	}{client.Name, user.DisplayName, nonce, localCallback, lang, labels, owned})
}
