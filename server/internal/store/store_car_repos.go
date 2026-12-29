package store

import (
	"database/sql"

	"checkin/server/internal/bmwcover"
	"checkin/server/internal/domain"
)

// carCore holds the state shared by all car-scoped repositories: the database
// handles, authorized scope and cover manifest. Shared private helpers live
// here so repositories can reuse them without depending on a sibling.
type carCore struct {
	account        *storeCore
	summaryReaders *sql.DB
	DB             *sql.DB
	scope          domain.CarScope
	covers         bmwcover.Manifest
}

// Domain repositories split the former CarStore method set by bounded area.
// Each embeds the shared core; CarStore composes them so existing callers and
// method expressions keep working.
type (
	CarRepo         struct{ *carCore }
	ExpenseRepo     struct{ *carCore }
	AttachmentRepo  struct{ *carCore }
	MaintenanceRepo struct{ *carCore }
	ReminderRepo    struct{ *carCore }
	ParkingRepo     struct{ *carCore }
	SymptomRepo     struct{ *carCore }
	ClubRepo        struct{ *carCore }
	AutomationRepo  struct{ *carCore }
	TelegramRepo    struct{ *carCore }
	DossierRepo     struct{ *carCore }
	MCPRepo         struct{ *carCore }
	WrappedRepo     struct{ *carCore }
	FamilyRepo      struct{ *carCore }
	HandoffRepo     struct{ *carCore }
)

// CarStore operates on a car selected through an account lookup.
type CarStore struct {
	*carCore
	*CarRepo
	*ExpenseRepo
	*AttachmentRepo
	*MaintenanceRepo
	*ReminderRepo
	*ParkingRepo
	*SymptomRepo
	*ClubRepo
	*AutomationRepo
	*TelegramRepo
	*DossierRepo
	*MCPRepo
	*WrappedRepo
	*FamilyRepo
	*HandoffRepo
}

func newCarStore(account *storeCore, scope domain.CarScope) *CarStore {
	core := &carCore{
		account:        account,
		summaryReaders: account.summaryReaders,
		DB:             account.DB,
		scope:          scope,
		covers:         account.covers,
	}
	return &CarStore{
		carCore:         core,
		CarRepo:         &CarRepo{core},
		ExpenseRepo:     &ExpenseRepo{core},
		AttachmentRepo:  &AttachmentRepo{core},
		MaintenanceRepo: &MaintenanceRepo{core},
		ReminderRepo:    &ReminderRepo{core},
		ParkingRepo:     &ParkingRepo{core},
		SymptomRepo:     &SymptomRepo{core},
		ClubRepo:        &ClubRepo{core},
		AutomationRepo:  &AutomationRepo{core},
		TelegramRepo:    &TelegramRepo{core},
		DossierRepo:     &DossierRepo{core},
		MCPRepo:         &MCPRepo{core},
		WrappedRepo:     &WrappedRepo{core},
		FamilyRepo:      &FamilyRepo{core},
		HandoffRepo:     &HandoffRepo{core},
	}
}
