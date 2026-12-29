package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// accessStore is the authorization port used by request middleware.
type accessStore interface {
	caraccess.UserReader
	caraccess.Authorizer
}

// accessGate owns write admission and per-car authorization for HTTP
// handlers. Keeping it separate from feature modules lets each module reuse
// the same access rules without depending on the full API or store.
type accessGate struct {
	auth   *auth.Service
	store  accessStore
	forCar func(scope domain.CarScope) carRepositories
}

func (a *accessGate) requestScope(scope domain.CarScope) carRequestScope {
	return newCarRequestScope(scope, a.forCar(scope))
}

func (a *accessGate) withCarScope(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("carId"), 10, 64)
		if err != nil || id <= 0 {
			handleError(w, r, store.ErrNotFound)
			return
		}
		a.withAuthorizedCar(w, r, domain.CarID(id), carPerm(r), next)
	}
}

func (a *accessGate) withAuthorizedCar(w http.ResponseWriter, r *http.Request, carID domain.CarID, perm store.CarPerm, next http.HandlerFunc) {
	actorID := a.auth.UserID(r.Context())
	scope, err := caraccess.Authorize(r.Context(), a.store, a.refresh(), actorID, carID, perm)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if scope.Role == string(domain.RoleViewer) && r.Method != http.MethodGet && r.Method != http.MethodHead {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	ctx := store.WithActor(r.Context(), scope.ActorID)
	ctx = context.WithValue(ctx, carRequestKey{}, a.requestScope(scope))
	next(w, r.WithContext(ctx))
}

func (a *accessGate) ensureWritable(ctx context.Context, userID domain.UserID) error {
	return caraccess.EnsureWritable(ctx, a.store, a.refresh(), userID)
}

func (a *accessGate) refresh() caraccess.Refresh {
	if gate := a.auth.Gate(); gate != nil {
		return gate.EnsureFresh
	}
	return nil
}

func carPerm(r *http.Request) store.CarPerm {
	if r.Method == http.MethodGet || r.Method == http.MethodHead ||
		(r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/analytics/events")) {
		return store.PermRead
	}
	rest := strings.TrimPrefix(r.URL.Path, prefix+"/cars/")
	_, rest, ok := strings.Cut(rest, "/")
	if !ok {
		return store.PermManage
	}
	rest = "/" + rest
	// Running a read-only proactive scenario is a read action: family editors
	// and read-only owners can use the local deterministic fallback.
	if r.Method == http.MethodPost && strings.HasPrefix(rest, "/assistant/scenarios/") && strings.HasSuffix(rest, "/run") {
		return store.PermRead
	}
	// Owners can still revoke external access after their subscription ends.
	// The handlers also check ownership, as PermRead includes family editors.
	if r.Method == http.MethodDelete && (rest == "/service-book/share" || rest == "/service-book/transfer" || strings.HasPrefix(rest, "/transfer-offers/") || rest == "/sto-link" ||
		rest == "/inbound-email" || rest == "/benchmarks" ||
		strings.HasPrefix(rest, "/family/members/") || strings.HasPrefix(rest, "/automation-tokens/")) {
		return store.PermRead
	}
	if (rest == "/saved-places" && r.Method == http.MethodPut) ||
		(rest == "/expenses" && r.Method == http.MethodPost) ||
		(rest == "/receipts/expenses" && r.Method == http.MethodPost) ||
		(strings.HasPrefix(rest, "/expenses/") && !strings.Contains(rest, "/csv/") &&
			(r.Method == http.MethodPatch || r.Method == http.MethodDelete)) {
		return store.PermRecordFuel
	}
	if isRecordPath(r.Method, rest) {
		return store.PermRecord
	}
	return store.PermManage
}
