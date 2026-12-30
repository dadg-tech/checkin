package garagemcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Old servers accept only ckm_. A binary rollback must not grant write access
// to a token that was issued for reading only.
const tokenPrefix = "ck2_"
const oauthTokenPrefix = "cko_"
const legacyTokenPrefix = "ckm_"
const tokenBytes = 32
const maxRequestBytes = 64 << 10

func GenerateToken() (string, [sha256.Size]byte) {
	var random [tokenBytes]byte
	rand.Read(random[:])
	token := tokenPrefix + hex.EncodeToString(random[:])
	return token, sha256.Sum256([]byte(token))
}

// A rollback to a server without vehicle consent must reject these credentials.
func OAuthDigest(resource, secret string) [sha256.Size]byte {
	return sha256.Sum256([]byte("mcp-cars-v1\x00" + resource + "\x00" + secret))
}

func GenerateOAuthToken(resource string) (string, [sha256.Size]byte) {
	var random [tokenBytes]byte
	rand.Read(random[:])
	token := oauthTokenPrefix + hex.EncodeToString(random[:])
	return token, OAuthDigest(resource, token)
}

type adapter struct {
	store   garageStore
	forCar  func(domain.CarScope) garageCarStore
	issuer  string
	refresh caraccess.Refresh
}

type authenticatedUserKey struct{}
type tokenDigestKey struct{}
type carGrantKey struct{}
type refreshedOwnerKey struct{}

func carGrant(ctx context.Context) store.MCPCarGrant {
	grant, _ := ctx.Value(carGrantKey{}).(store.MCPCarGrant)
	return grant
}

func (a *adapter) transport(scopes store.MCPScopes) http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "checkin", Title: "Check-in", Version: "1.3.0"}, &mcp.ServerOptions{
		Instructions: serverInstructions,
		SetCacheable: func(_ context.Context, _ mcp.Request, c *mcp.Cacheable) {
			*c = mcp.Cacheable{CacheScope: "private"}
		},
	})
	a.registerContext(server, scopes)
	if scopes&(store.MCPRead|store.MCPWrite|store.MCPManageCars) != 0 {
		list := readTool("list_cars", "List cars",
			"List the account's cars, active first. Use id as carId in other tools.")
		if scopes&store.MCPRead == 0 {
			scope := "write"
			if scopes&store.MCPWrite == 0 {
				scope = "manage_cars"
			}
			list.Meta = oauthMeta(scope)
		}
		mcp.AddTool(server, list, func(ctx context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, carList, error) {
			cars, err := a.listCars(ctx, scopes&store.MCPRead != 0)
			return nil, cars, err
		})
	}
	if scopes&(store.MCPRead|store.MCPPassport|store.MCPImportExpenses|store.MCPAttachments) != 0 {
		registerApp(server, a.issuer)
	}
	for _, group := range []struct {
		required store.MCPScopes
		register func(*mcp.Server)
	}{
		{store.MCPEditCar, a.registerCarEdits},
		{store.MCPManageCars, a.registerCarLifecycle},
		{store.MCPEditExpenses, a.registerExpenseEdits},
		{store.MCPWrite, a.registerWriteTools},
		{store.MCPRead, a.registerReadTools},
		{store.MCPRead, registerBMW},
		{store.MCPRead, a.registerInsights},
		{store.MCPRead, a.registerAssistantScenarios},
		{store.MCPPassport, a.registerPassportTool},
		{store.MCPManage, a.registerActionTools},
		{store.MCPManageRecords, a.registerManagement},
		{store.MCPRead, a.registerOdometerHistory},
		{store.MCPRead, a.registerOwnership},
		{store.MCPPassport | store.MCPEditPassport, a.registerPassportEdits},
		{store.MCPEditRecords, a.registerRecordEdits},
		{store.MCPAttachments, a.registerAttachments},
		{store.MCPImportExpenses, a.registerImports},
	} {
		if scopes&group.required == group.required {
			group.register(server)
		}
	}
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless:           true,
		JSONResponse:        true,
		MaxRequestBodyBytes: maxRequestBytes,
		// The loopback proxy can preserve the public Host.
		DisableLocalhostProtection: true,
	})
}

func SecureTransport(r *http.Request) bool {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	return r.TLS != nil || (err == nil && peer.Addr().Unmap().IsLoopback())
}

func newAdapter(db *store.Store, issuer string) *adapter {
	return newAdapterWithRefresh(db, issuer, nil)
}

func newAdapterWithRefresh(db *store.Store, issuer string, refresh caraccess.Refresh) *adapter {
	return &adapter{
		store: db,
		forCar: func(scope domain.CarScope) garageCarStore {
			return db.ForCar(scope)
		},
		issuer:  issuer,
		refresh: refresh,
	}
}

func NewHTTPHandler(db *store.Store, issuer string, writable func(context.Context, domain.UserID) error) http.Handler {
	return NewHTTPHandlerWithRefresh(db, issuer, writable, nil)
}

func NewHTTPHandlerWithRefresh(db *store.Store, issuer string, writable func(context.Context, domain.UserID) error, refresh caraccess.Refresh) http.Handler {
	if writable == nil {
		writable = func(ctx context.Context, id domain.UserID) error {
			user, err := db.User(ctx, id)
			if err == nil && !user.Access.AllowsWrite() {
				return domain.ErrAccessReadOnly
			}
			return err
		}
	}
	// Reuse immutable tool sets, never credentials or account data. The same
	// registration controls both tools/list and direct tools/call requests.
	a := newAdapterWithRefresh(db, issuer, refresh)
	var transports sync.Map
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Values("Origin")) != 0 {
			http.Error(w, "Origin is not allowed on this MCP endpoint", http.StatusForbidden)
			return
		}
		if !SecureTransport(r) {
			http.Error(w, "MCP requires HTTPS or a loopback proxy", http.StatusForbidden)
			return
		}
		var err error
		var userID domain.UserID
		var scopes store.MCPScopes
		var digest [sha256.Size]byte
		if token := bearerToken(r.Header.Values("Authorization")); token != "" {
			digest = sha256.Sum256([]byte(token))
			if strings.HasPrefix(token, oauthTokenPrefix) {
				digest = OAuthDigest(issuer+"/api/v1/mcp", token)
			}
			userID, scopes, err = db.MCPTokenAccess(r.Context(), digest[:], time.Now())
			if err == nil && strings.HasPrefix(token, oauthTokenPrefix) {
				grant, grantErr := db.MCPOAuthCars(r.Context(), digest[:])
				if grantErr != nil {
					userID, err = 0, grantErr
				} else {
					r = r.WithContext(context.WithValue(r.Context(), carGrantKey{}, grant))
				}
			}
			if err != nil && !errors.Is(err, store.ErrNotFound) {
				slog.Error("MCP token lookup failed", "error", err)
				http.Error(w, "Could not authenticate the request", http.StatusInternalServerError)
				return
			}
		}
		if userID == 0 || scopes == 0 || scopes&^store.MCPAll != 0 {
			challenge := `Bearer realm="checkin-mcp"`
			if issuer != "" {
				challenge += `, resource_metadata="` + issuer + `/.well-known/oauth-protected-resource/api/v1/mcp", scope="read"`
			}
			w.Header().Set("WWW-Authenticate", challenge)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		err = writable(r.Context(), userID)
		readOnly := errors.Is(err, domain.ErrAccessReadOnly)
		if err != nil && !readOnly {
			slog.Error("MCP access check failed", "error", err)
			http.Error(w, "Could not authenticate the request", http.StatusInternalServerError)
			return
		}
		if readOnly {
			// Constrain both discovery and dispatch, independent of the HTTP
			// preflight that returns a useful 403 for a direct write.
			scopes &= store.MCPRead | store.MCPPassport
		}
		reqCtx, err := checkMCPWrites(r, db, a.refresh, userID, readOnly, writable)
		if errors.Is(err, domain.ErrAccessReadOnly) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":{"code":"READ_ONLY","message":"Гараж сейчас только для просмотра. Продлите подписку, чтобы записывать и менять данные."}}` + "\n"))
			return
		}
		if err != nil {
			slog.Error("MCP owner access check failed", "error", err)
			http.Error(w, "Could not authenticate the request", http.StatusInternalServerError)
			return
		}
		ctx := store.WithActor(reqCtx, userID)
		ctx = store.WithAnalyticsSource(ctx, "mcp")
		if err := db.RecordAnalyticsActivity(ctx, userID, time.Now()); err != nil {
			slog.Error("record MCP analytics activity", "error", err)
		}
		ctx = context.WithValue(ctx, authenticatedUserKey{}, userID)
		ctx = context.WithValue(ctx, tokenDigestKey{}, digest)
		cached, ok := transports.Load(scopes)
		if !ok {
			cached, _ = transports.LoadOrStore(scopes, sync.OnceValue(func() http.Handler { return a.transport(scopes) }))
		}
		cached.(func() http.Handler)().ServeHTTP(w, r.WithContext(ctx))
	})
}

func checkMCPWrites(r *http.Request, db garageStore, refresh caraccess.Refresh, userID domain.UserID, readOnly bool, writable func(context.Context, domain.UserID) error) (context.Context, error) {
	refreshed := make(map[domain.UserID]struct{})
	body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBytes+1))
	if err != nil {
		return r.Context(), err
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	if len(body) > maxRequestBytes {
		// Let the SDK reject oversized requests with HTTP 413.
		return r.Context(), nil
	}
	// Older MCP protocol versions also accept JSON-RPC batches. Check the
	// entire batch before dispatch so that no partial mutation can occur.
	var messages []json.RawMessage
	if bytes.HasPrefix(bytes.TrimSpace(body), []byte("[")) {
		if err := json.Unmarshal(body, &messages); err != nil {
			return r.Context(), nil // The SDK rejects malformed JSON.
		}
	} else {
		messages = []json.RawMessage{body}
	}
	for _, message := range messages {
		var payload struct {
			Method string `json:"method"`
			Params struct {
				Name      string `json:"name"`
				Arguments struct {
					CarID domain.CarID `json:"carId"`
				} `json:"arguments"`
			} `json:"params"`
		}
		if json.Unmarshal(message, &payload) != nil || payload.Method != "tools/call" || toolPermission(payload.Params.Name) == store.PermRead {
			continue
		}
		if readOnly {
			return r.Context(), domain.ErrAccessReadOnly
		}
		if carGrant(r.Context()).TokenID != 0 || isGarageManagementTool(payload.Params.Name) {
			continue
		}
		// Refresh membership only for an owner whose car the actor can see.
		// The tool itself still enforces its specific record/manage permission.
		var scope domain.CarScope
		if id := payload.Params.Arguments.CarID; id == 0 {
			scope, err = db.ActiveCarScope(r.Context(), userID)
		} else {
			scope, err = caraccess.Authorize(r.Context(), db, refresh, userID, id, store.PermRead)
		}
		if errors.Is(err, store.ErrNotFound) {
			continue
		}
		if err != nil {
			return r.Context(), err
		}
		if scope.UserID != userID {
			if err := writable(r.Context(), scope.UserID); err != nil {
				return r.Context(), err
			}
			refreshed[scope.UserID] = struct{}{}
		}
	}
	return context.WithValue(r.Context(), refreshedOwnerKey{}, refreshed), nil
}

func bearerToken(headers []string) string {
	if len(headers) != 1 {
		return ""
	}
	scheme, token, ok := strings.Cut(headers[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || len(token) != len(tokenPrefix)+hex.EncodedLen(tokenBytes) ||
		(!strings.HasPrefix(token, tokenPrefix) && !strings.HasPrefix(token, legacyTokenPrefix) && !strings.HasPrefix(token, oauthTokenPrefix)) {
		return ""
	}
	return token
}
