package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// accessStore is the authorization port used by request middleware.
type accessStore interface {
	User(ctx context.Context, id domain.UserID) (domain.User, error)
	AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error)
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
	if perm != store.PermRead {
		if gate := a.auth.Gate(); gate != nil {
			readScope, err := a.store.AuthorizeCar(r.Context(), actorID, carID, store.PermRead)
			if err != nil {
				handleError(w, r, err)
				return
			}
			if readScope.UserID != readScope.ActorID {
				if err := gate.EnsureFresh(r.Context(), readScope.UserID); err != nil {
					handleError(w, r, err)
					return
				}
			}
		}
	}
	scope, err := a.store.AuthorizeCar(r.Context(), actorID, carID, perm)
	if err != nil {
		handleError(w, r, err)
		return
	}
	ctx := store.WithActor(r.Context(), scope.ActorID)
	ctx = context.WithValue(ctx, carRequestKey{}, a.requestScope(scope))
	next(w, r.WithContext(ctx))
}

func (a *accessGate) ensureWritable(ctx context.Context, userID domain.UserID) error {
	if gate := a.auth.Gate(); gate != nil {
		if err := gate.EnsureFresh(ctx, userID); err != nil {
			return err
		}
	}
	user, err := a.store.User(ctx, userID)
	if err != nil {
		return err
	}
	if !user.Access.AllowsWrite() {
		return domain.ErrAccessReadOnly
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
	// Owners can still revoke external access after their subscription ends.
	// The handlers also check ownership, as PermRead includes family editors.
	if r.Method == http.MethodDelete && (rest == "/service-book/share" || rest == "/service-book/transfer" || rest == "/sto-link" ||
		rest == "/inbound-email" ||
		strings.HasPrefix(rest, "/family/members/") || strings.HasPrefix(rest, "/automation-tokens/")) {
		return store.PermRead
	}
	if isRecordPath(r.Method, rest) {
		return store.PermRecord
	}
	return store.PermManage
}
