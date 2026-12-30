package auth

import (
	"context"
	"crypto/sha256"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// GaragePort is the account and DADG identity persistence port used by auth.
// Concrete store.Store satisfies it.
type GaragePort interface {
	AdmitTelegramUser(ctx context.Context, telegramID int64, name, code string) (domain.User, error)
	Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error)
	CheckDADGLinkAllowed(ctx context.Context, userID domain.UserID, issuer, subject string) error
	ClaimDADGLinkProofJTI(ctx context.Context, issuer, jti string, now, expiresAt int64) (bool, error)
	ClaimMiniAppExchange(ctx context.Context, digest [sha256.Size]byte, now, expiresAt int64) (bool, error)
	ConsumeDADGLinkConfirmation(ctx context.Context, state, browserKey string) (store.DADGLinkConfirmation, error)
	ConsumeDADGLinkHandoff(ctx context.Context, tokenHash string) (store.DADGLinkHandoff, error)
	ConsumeDADGOIDCTransaction(ctx context.Context, state, browserKey string) (store.DADGOIDCTransaction, error)
	CreateDADGLinkConfirmation(ctx context.Context, state, browserKey string, now int64, confirmation store.DADGLinkConfirmation) error
	CreateDADGLinkHandoff(ctx context.Context, tokenHash string, now int64, handoff store.DADGLinkHandoff) error
	CreateDADGOIDCTransaction(ctx context.Context, state, browserKey string, tx store.DADGOIDCTransaction) error
	EnsureDADGUserWithDefaultCar(ctx context.Context, issuer, subject, displayName string) (domain.User, error)
	EnsureDevGuest(ctx context.Context, telegramID int64, name string) (domain.User, error)
	EnsureUserWithDefaultCar(ctx context.Context, telegramID int64, displayName string) (domain.User, error)
	FindDADGUser(ctx context.Context, issuer, subject string) (domain.User, error)
	HasDADGIdentity(ctx context.Context, userID domain.UserID, issuer string) (bool, error)
	IncrementSessionEpoch(ctx context.Context, id domain.UserID) error
	LinkDADGIdentity(ctx context.Context, userID domain.UserID, issuer, subject string) error
	LinkDADGIdentityWithLink(ctx context.Context, userID domain.UserID, issuer, subject, linkID string, linkGeneration int64) error
	NewSessionStore() store.SessionStore
	PeekDADGLinkHandoff(ctx context.Context, tokenHash string) (store.DADGLinkHandoff, error)
	ReleaseMiniAppExchange(ctx context.Context, digest [sha256.Size]byte) error
	SessionAccount(ctx context.Context, id domain.UserID) (store.SessionAccount, error)
	SetOwnerTelegramID(id int64)
	UpdateDADGLinkMetadata(ctx context.Context, issuer, subject, linkID string, linkGeneration int64) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}
