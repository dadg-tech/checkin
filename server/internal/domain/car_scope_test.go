package domain

import "testing"

func TestCarScopeRolesAndAuthorship(t *testing.T) {
	t.Parallel()
	actor := UserID(11)
	other := UserID(12)
	own := &RecordAuthor{ID: actor}
	foreign := &RecordAuthor{ID: other}

	cases := []struct {
		role          AccessRole
		owner, editor bool
		mutateOwn     bool
		mutateForeign bool
		mutateNil     bool
	}{
		{RoleOwner, true, false, true, true, true},
		{RoleEditor, false, true, true, false, false},
		{RoleFuelOnly, false, false, true, false, false},
		{RoleViewer, false, false, false, false, false},
		{"", true, false, true, true, true},
	}
	for _, tc := range cases {
		scope := CarScope{UserID: 7, ActorID: actor, CarID: 19, Role: string(tc.role)}
		if tc.owner {
			scope.UserID = actor
		}
		if scope.IsOwner() != tc.owner || scope.IsEditor() != tc.editor {
			t.Fatalf("role %q owner/editor = %v/%v", tc.role, scope.IsOwner(), scope.IsEditor())
		}
		if got := scope.CanMutateBy(own); got != tc.mutateOwn {
			t.Fatalf("role %q own = %v, want %v", tc.role, got, tc.mutateOwn)
		}
		if got := scope.CanMutateBy(foreign); got != tc.mutateForeign {
			t.Fatalf("role %q foreign = %v, want %v", tc.role, got, tc.mutateForeign)
		}
		if got := scope.CanMutateBy(nil); got != tc.mutateNil {
			t.Fatalf("role %q nil = %v, want %v", tc.role, got, tc.mutateNil)
		}
	}
}

func TestOwnerRoleNeedsOwnerAccount(t *testing.T) {
	t.Parallel()
	for _, role := range []AccessRole{RoleOwner, ""} {
		scope := CarScope{UserID: 7, ActorID: 11, CarID: 19, Role: string(role)}
		if scope.IsOwner() || scope.CanMutateBy(&RecordAuthor{ID: 11}) {
			t.Errorf("role %q made another account the owner", role)
		}
		scope.ActorID = 0
		if !scope.IsOwner() {
			t.Errorf("role %q without an actor is not the owner", role)
		}
	}
	for role, want := range map[AccessRole]bool{
		RoleOwner: true, RoleEditor: true, RoleFuelOnly: true, RoleViewer: false, "": false, "new_role": false,
	} {
		if role.CanRecord() != want {
			t.Errorf("role %q CanRecord = %t, want %t", role, !want, want)
		}
	}
}
