// Package invitations coordinates friend and family admission.
package invitations

import (
	"context"
	"errors"
	"net/url"
	"strings"

	"checkin/server/internal/domain"
)

var (
	ErrInviteInvalid  = errors.New("invitation is invalid or already used")
	ErrAccessRequired = errors.New("club access required")
)

type AdmissionStore interface {
	EnsureUserWithDefaultCar(context.Context, int64, string) (domain.User, error)
	AdmitGarageMember(context.Context, int64, string, string) (domain.User, error)
	AdmitTelegramUser(context.Context, int64, string, string) (domain.User, error)
}

type Admission struct {
	TelegramID        int64
	Name, Code, Kind  string
	Granted, Existing bool
}

// Admit receives the classified invitation and membership decision from the
// gate. Members still redeem family links, but never consume friend slots.
func Admit(ctx context.Context, repo AdmissionStore, in Admission) (domain.User, error) {
	if in.Granted {
		user, err := repo.EnsureUserWithDefaultCar(ctx, in.TelegramID, in.Name)
		if err != nil || in.Kind != "family" {
			return user, err
		}
	}
	switch {
	case in.Kind == "family":
		return repo.AdmitGarageMember(ctx, in.TelegramID, in.Name, in.Code)
	case in.Code != "":
		return repo.AdmitTelegramUser(ctx, in.TelegramID, in.Name, in.Code)
	case in.Existing:
		return repo.EnsureUserWithDefaultCar(ctx, in.TelegramID, in.Name)
	default:
		return domain.User{}, ErrAccessRequired
	}
}

type FamilyRedeemer interface {
	User(context.Context, domain.UserID) (domain.User, error)
	AdmitGarageMember(context.Context, int64, string, string) (domain.User, error)
}

func RedeemFamily(ctx context.Context, repo FamilyRedeemer, actor domain.UserID, raw string) error {
	code := normalizeFamilyInviteCode(raw)
	if code == "" {
		return ErrInviteInvalid
	}
	user, err := repo.User(ctx, actor)
	if err != nil {
		return err
	}
	_, err = repo.AdmitGarageMember(ctx, user.TelegramID, user.DisplayName, code)
	return err
}

func normalizeFamilyInviteCode(raw string) string {
	value := strings.TrimSpace(raw)
	if strings.Contains(value, "://") {
		link, err := url.Parse(value)
		if err != nil || link.Scheme != "https" || !strings.EqualFold(link.Host, "t.me") || link.User != nil {
			return ""
		}
		bot := strings.TrimPrefix(link.Path, "/")
		start := link.Query()["start"]
		if bot == "" || strings.Contains(bot, "/") || len(start) != 1 || !strings.HasPrefix(start[0], "fam_") {
			return ""
		}
		value = start[0]
	} else if len(value) == 22 {
		// A random raw code can itself begin with fam_ or inv_.
		return value
	}
	code, _ := strings.CutPrefix(value, "fam_")
	if len(code) != 22 {
		return ""
	}
	return code
}
