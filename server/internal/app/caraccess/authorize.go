// Package caraccess resolves permissions against the car owner's subscription.
package caraccess

import (
	"context"
	"errors"

	"checkin/server/internal/domain"
)

var ErrCarForbidden = errors.New("car action forbidden")

type Permission string

const (
	Read       Permission = "read"
	Record     Permission = "record"
	RecordFuel Permission = "record_fuel"
	Manage     Permission = "manage"
)

// CheckScope applies to a verified owner or active member only.
func CheckScope(scope domain.CarScope, perm Permission) (domain.CarScope, error) {
	if perm == Read {
		return scope, nil
	}
	if scope.Role == string(domain.RoleViewer) {
		return domain.CarScope{}, ErrCarForbidden
	}
	if !scope.WritesAllowed {
		return domain.CarScope{}, domain.ErrAccessReadOnly
	}
	if scope.Role == string(domain.RoleFuelOnly) {
		if perm == RecordFuel {
			return scope, nil
		}
		return domain.CarScope{}, ErrCarForbidden
	}
	if perm == Record || perm == RecordFuel || (perm == Manage && scope.Role == string(domain.RoleOwner)) {
		return scope, nil
	}
	return domain.CarScope{}, ErrCarForbidden
}

type Authorizer interface {
	AuthorizeCar(context.Context, domain.UserID, domain.CarID, Permission) (domain.CarScope, error)
}

type Refresh func(context.Context, domain.UserID) error

// Authorize refreshes a family owner's subscription before the definitive
// write check. The actor has already been refreshed by the caller.
func Authorize(ctx context.Context, repo Authorizer, refresh Refresh, actor domain.UserID, car domain.CarID, perm Permission) (domain.CarScope, error) {
	if perm != Read && refresh != nil {
		scope, err := repo.AuthorizeCar(ctx, actor, car, Read)
		if err != nil {
			return domain.CarScope{}, err
		}
		if scope.Role == string(domain.RoleViewer) {
			return CheckScope(scope, perm)
		}
		if scope.UserID != scope.ActorID {
			if err := refresh(ctx, scope.UserID); err != nil {
				return domain.CarScope{}, err
			}
		}
	}
	return repo.AuthorizeCar(ctx, actor, car, perm)
}

type UserReader interface {
	User(context.Context, domain.UserID) (domain.User, error)
}

func EnsureWritable(ctx context.Context, repo UserReader, refresh Refresh, actor domain.UserID) error {
	if refresh != nil {
		if err := refresh(ctx, actor); err != nil {
			return err
		}
	}
	user, err := repo.User(ctx, actor)
	if err != nil {
		return err
	}
	if !user.Access.AllowsWrite() {
		return domain.ErrAccessReadOnly
	}
	return nil
}
