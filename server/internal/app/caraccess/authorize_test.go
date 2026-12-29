package caraccess

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

type familyAccess struct {
	scope domain.CarScope
	calls []Permission
}

func (f *familyAccess) AuthorizeCar(_ context.Context, actor domain.UserID, id domain.CarID, perm Permission) (domain.CarScope, error) {
	f.calls = append(f.calls, perm)
	if actor != f.scope.ActorID || id != f.scope.CarID {
		return domain.CarScope{}, ErrCarForbidden
	}
	return CheckScope(f.scope, perm)
}

func TestFamilyWriteRechecksOwnerAfterRefresh(t *testing.T) {
	repo := &familyAccess{scope: domain.CarScope{UserID: 7, ActorID: 11, CarID: 19, Role: string(domain.RoleEditor)}}
	refresh := func(_ context.Context, owner domain.UserID) error {
		if owner != 7 || len(repo.calls) != 1 || repo.calls[0] != Read {
			t.Fatalf("refresh %d after %v", owner, repo.calls)
		}
		repo.scope.WritesAllowed = true
		return nil
	}
	scope, err := Authorize(t.Context(), repo, refresh, 11, 19, Record)
	if err != nil || scope != repo.scope || len(repo.calls) != 2 || repo.calls[1] != Record {
		t.Fatalf("scope %+v, calls %v, error %v", scope, repo.calls, err)
	}
	if _, err := CheckScope(scope, Manage); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor management error %v", err)
	}
	repo.scope.WritesAllowed = false
	if _, err := CheckScope(repo.scope, Manage); !errors.Is(err, domain.ErrAccessReadOnly) {
		t.Fatalf("read-only precedence %v", err)
	}
}

func TestFuelOnlyScopePermissions(t *testing.T) {
	t.Parallel()
	scope := domain.CarScope{UserID: 7, ActorID: 11, CarID: 19, Role: string(domain.RoleFuelOnly), WritesAllowed: true}
	if got, err := CheckScope(scope, Read); err != nil || got != scope {
		t.Fatalf("read = %+v, %v", got, err)
	}
	if got, err := CheckScope(scope, RecordFuel); err != nil || got != scope {
		t.Fatalf("fuel record = %+v, %v", got, err)
	}
	for _, perm := range []Permission{Record, Manage} {
		if _, err := CheckScope(scope, perm); !errors.Is(err, ErrCarForbidden) {
			t.Fatalf("%s error = %v", perm, err)
		}
	}
	scope.WritesAllowed = false
	if _, err := CheckScope(scope, RecordFuel); !errors.Is(err, domain.ErrAccessReadOnly) {
		t.Fatalf("read-only fuel record = %v", err)
	}
	for _, role := range []domain.AccessRole{domain.RoleOwner, domain.RoleEditor} {
		if _, err := CheckScope(domain.CarScope{Role: string(role), WritesAllowed: true}, RecordFuel); err != nil {
			t.Fatalf("%s fuel record = %v", role, err)
		}
	}
}
