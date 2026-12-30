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
