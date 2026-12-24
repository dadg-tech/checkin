package invitations

import (
	"context"
	"errors"

	"checkin/server/internal/domain"
)

var ErrFamilyForbidden = errors.New("family access is managed by the garage owner")

// RequireOwner also applies to revocations, which remain available on read-only cars.
func RequireOwner(scope domain.CarScope) error {
	if scope.ActorID != scope.UserID {
		return ErrFamilyForbidden
	}
	return nil
}

// FamilyWriter keeps the private code and quota snapshot in the adapter.
// The receipt can produce links without exposing the code to the caller.
type FamilyWriter[T, S any] func(context.Context, domain.UserID, domain.CarID, string) (T, S, error)

func IssueFamily[T interface{ WithLinks(string) T }, S any](ctx context.Context, scope domain.CarScope, username, key string, write FamilyWriter[T, S]) (T, S, error) {
	if err := RequireOwner(scope); err != nil {
		var invite T
		var status S
		return invite, status, err
	}
	invite, status, err := write(ctx, scope.ActorID, scope.CarID, "family:"+key)
	if err != nil {
		return invite, status, err
	}
	return invite.WithLinks(username), status, nil
}
