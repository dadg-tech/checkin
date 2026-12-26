package auth

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

// GaragePort is the account and DADG identity persistence port used by auth.
// Concrete store.Store satisfies it.
type GaragePort interface {
	AdmitTelegramUser(ctx context.Context, telegramID int64, name, code string) (domain.User, error)
	Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error)
	CheckDADGLinkAllowed(ctx context.Context, userID domain.UserID, issuer, subject string) error
	Database() *sql.DB
	EnsureDADGUserWithDefaultCar(ctx context.Context, issuer, subject, displayName string) (domain.User, error)
	EnsureDevGuest(ctx context.Context, telegramID int64, name string) (domain.User, error)
	EnsureUserWithDefaultCar(ctx context.Context, telegramID int64, displayName string) (domain.User, error)
	FindDADGUser(ctx context.Context, issuer, subject string) (domain.User, error)
	HasDADGIdentity(ctx context.Context, userID domain.UserID, issuer string) (bool, error)
	IsPostgres() bool
	LinkDADGIdentity(ctx context.Context, userID domain.UserID, issuer, subject string) error
	LinkDADGIdentityWithLink(ctx context.Context, userID domain.UserID, issuer, subject, linkID string, linkGeneration int64) error
	SetOwnerTelegramID(id int64)
	UpdateDADGLinkMetadata(ctx context.Context, issuer, subject, linkID string, linkGeneration int64) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}
