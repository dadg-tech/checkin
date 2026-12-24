package invitations

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

type admissionLog struct{ calls string }

func (a *admissionLog) EnsureUserWithDefaultCar(context.Context, int64, string) (domain.User, error) {
	a.calls += "ensure "
	return domain.User{}, nil
}

func (a *admissionLog) AdmitGarageMember(context.Context, int64, string, string) (domain.User, error) {
	a.calls += "family"
	return domain.User{}, nil
}

func (a *admissionLog) AdmitTelegramUser(context.Context, int64, string, string) (domain.User, error) {
	a.calls += "friend"
	return domain.User{}, nil
}

func TestAdmissionPreservesFamilyGrant(t *testing.T) {
	for _, tc := range []struct {
		kind    string
		granted bool
		want    string
	}{
		{"family", true, "ensure family"},
		{"family", false, "family"},
		{"friend", true, "ensure "},
		{"friend", false, "friend"},
	} {
		repo := &admissionLog{}
		_, err := Admit(t.Context(), repo, Admission{TelegramID: 77, Kind: tc.kind, Code: "code", Granted: tc.granted})
		if err != nil || repo.calls != tc.want {
			t.Errorf("%+v: got %q, error %v", tc, repo.calls, err)
		}
	}
}

func TestFamilyCodePreservesRawPrefix(t *testing.T) {
	const code = "fam_123456789012345678"
	for _, raw := range []string{code, "fam_" + code, "https://t.me/example_bot?start=fam_" + code} {
		if got := normalizeFamilyInviteCode(raw); got != code {
			t.Errorf("normalized %q to %q", raw, got)
		}
	}
	if err := RedeemFamily(t.Context(), nil, 1, "https://t.me/example_bot?start=fam_"+code+"&start=other"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("ambiguous link error %v", err)
	}
}
