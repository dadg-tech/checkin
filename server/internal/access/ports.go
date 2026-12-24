package access

import (
	"context"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// StorePort is the account and invitation persistence port used by the access
// gate. Concrete store.Store satisfies it.
type StorePort interface {
	AdmitGarageMember(ctx context.Context, telegramID int64, name, code string) (domain.User, error)
	AdmitTelegramUser(ctx context.Context, telegramID int64, name, code string) (domain.User, error)
	ChannelCache(ctx context.Context, telegramID int64) (store.ChannelCache, error)
	ClassifyInvite(ctx context.Context, code string) (string, error)
	EnsureDevGuest(ctx context.Context, telegramID int64, name string) (domain.User, error)
	EnsureUserWithDefaultCar(ctx context.Context, telegramID int64, displayName string) (domain.User, error)
	IsWhitelistLocked(telegramID int64) bool
	SaveChannelMember(ctx context.Context, telegramID int64, member bool, checkedAt string) error
	SaveChannelMemberIfUnchanged(ctx context.Context, telegramID int64, member bool, checkedAt string, previous store.ChannelCache) (bool, error)
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
	UserByTelegram(ctx context.Context, telegramID int64) (domain.User, error)
}
