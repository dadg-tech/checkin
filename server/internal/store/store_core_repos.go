package store

import (
	"context"
	"database/sql"
	"errors"
	"sync"

	"checkin/server/internal/bmwcover"
	"checkin/server/internal/domain"
	"checkin/server/internal/uploads"
)

// storeCore holds process-wide database handles and configuration shared by
// the account-level repositories. Lifecycle methods (open, migrate, backup,
// close, dialect) also live here.
type storeCore struct {
	dialect         Dialect
	target          string
	summaryReaders  *sql.DB
	analyticsReader *sql.DB
	readDSN         string
	inviteKey       string
	DB              *sql.DB
	ownerTelegramID int64
	billingIssuer   string
	renewBilling    func(context.Context, domain.UserID)
	envWhitelist    map[int64]bool
	covers          bmwcover.Manifest
	mediaFiles      uploads.Store
	mediaQuota      MediaQuota
	owner           *Store
	fuelInitMu      sync.Mutex
	fuelInitLocks   map[fuelInitKey]*fuelInitLock
}

// Account-level repositories split the former Store method set by bounded
// area. Store composes them so existing callers and method expressions keep
// working.
type (
	AccountRepo     struct{ *storeCore }
	GarageRepo      struct{ *storeCore }
	SharingRepo     struct{ *storeCore }
	CalendarRepo    struct{ *storeCore }
	AIRepo          struct{ *storeCore }
	OpsRepo         struct{ *storeCore }
	IntegrationRepo struct{ *storeCore }
	ReminderJobRepo struct{ *storeCore }
	WebhookRepo     struct{ *storeCore }
)

// Store is the account-level composition root for database repositories.
type Store struct {
	*storeCore
	*AccountRepo
	*GarageRepo
	*SharingRepo
	*CalendarRepo
	*AIRepo
	*OpsRepo
	*IntegrationRepo
	*ReminderJobRepo
	*WebhookRepo
}

// Explicit nil-safe forwarders keep direct method calls on a nil *Store from
// panicking while dereferencing an embedded repository pointer.
func (s *Store) Dialect() Dialect {
	if s == nil {
		return DialectSQLite
	}
	return s.storeCore.Dialect()
}

func (s *Store) IsPostgres() bool {
	if s == nil {
		return false
	}
	return s.storeCore.IsPostgres()
}

func (s *Store) Target() string {
	if s == nil {
		return ""
	}
	return s.storeCore.Target()
}

func (s *Store) Database() *sql.DB {
	if s == nil {
		return nil
	}
	return s.storeCore.Database()
}

func (s *Store) SetOwnerTelegramID(id int64) {
	if s == nil || s.storeCore == nil {
		return
	}
	s.storeCore.SetOwnerTelegramID(id)
}

func (s *Store) SetCovers(manifest bmwcover.Manifest) {
	if s == nil || s.storeCore == nil {
		return
	}
	s.storeCore.covers = manifest
}

func (s *Store) HealthCheck(ctx context.Context) (string, error) {
	if s == nil || s.storeCore == nil || s.OpsRepo == nil {
		return "", errors.New("database handle is nil")
	}
	return s.OpsRepo.HealthCheck(ctx)
}

func newStoreFromCore(core *storeCore) *Store {
	s := &Store{
		storeCore:       core,
		AccountRepo:     &AccountRepo{core},
		GarageRepo:      &GarageRepo{core},
		SharingRepo:     &SharingRepo{core},
		CalendarRepo:    &CalendarRepo{core},
		AIRepo:          &AIRepo{core},
		OpsRepo:         &OpsRepo{core},
		IntegrationRepo: &IntegrationRepo{core},
		ReminderJobRepo: &ReminderJobRepo{core},
		WebhookRepo:     &WebhookRepo{core},
	}
	core.owner = s
	return s
}
