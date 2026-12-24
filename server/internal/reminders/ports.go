package reminders

import (
	"context"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// StorePort is the account, reminder-job and AI-digest persistence port used
// by the reminder service.
type StorePort interface {
	ActiveCarScopes(ctx context.Context) ([]domain.CarScope, error)
	AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error)
	CarScope(ctx context.Context, userID domain.UserID, carID domain.CarID) (domain.CarScope, error)
	ClaimDueParkingWarnings(ctx context.Context, now time.Time, limit int) ([]store.DueParkingWarning, error)
	ClaimReminderJob(ctx context.Context, job store.ReminderJob, now time.Time) (store.ReminderJob, bool, error)
	ConfirmParkingWarningSent(ctx context.Context, id int64, claimToken string, sentAt time.Time) error
	DueReminderJobs(ctx context.Context, now time.Time) ([]store.ReminderJob, error)
	FinishReminderJob(ctx context.Context, job store.ReminderJob, next time.Time) error
	GetAIDigestInsight(ctx context.Context, carID domain.CarID, kind, periodKey string) (string, error)
	NextReminderRun(ctx context.Context, job store.ReminderJob, now, reportAt time.Time) (time.Time, error)
	PruneAIDigestInsights(ctx context.Context, olderThanISO string) (int64, error)
	RecordRetentionNotificationSent(ctx context.Context, userID domain.UserID, carID domain.CarID, kind, ref, target string, messageID int64, now time.Time)
	ReleaseParkingWarning(ctx context.Context, id int64, claimToken string) error
	ReleaseReminderJob(ctx context.Context, job store.ReminderJob) error
	RenewReminderJob(ctx context.Context, job store.ReminderJob) error
	SaveAIDigestInsight(ctx context.Context, carID domain.CarID, kind, periodKey, summary string) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// CarPort is the car-scoped persistence port used by reminder flows.
type CarPort interface {
	BeginReminderCheck(ctx context.Context, lease string) (promptedFor string, acquired bool, err error)
	Car(ctx context.Context) (domain.Car, error)
	ClaimMissedFuel(ctx context.Context, now time.Time) (*store.MissedFuelReminder, error)
	ClaimMonthlyReport(ctx context.Context, now time.Time) (*store.MonthlyReport, error)
	ClaimWeeklyDigest(ctx context.Context, now time.Time) (*store.WeeklyDigest, error)
	ClaimedParkingWarning(ctx context.Context, id int64, claimToken string) (domain.ParkingSession, error)
	Currency(ctx context.Context) (string, error)
	DueRecurringTemplates(ctx context.Context, today string) ([]domain.ExpenseTemplate, error)
	DueReminders(ctx context.Context, today string) ([]store.ScheduledReminder, error)
	EndReminderCheck(ctx context.Context, lease string) error
	FinishMissedFuel(ctx context.Context, id int64, messageID *int64) error
	FinishMonthlyReport(ctx context.Context, report *store.MonthlyReport, messageID *int64) error
	FinishReminderBatch(ctx context.Context, attempts []*store.ReminderAttempt, messageID int64, sentAt string, retry bool) error
	FinishWeeklyDigest(ctx context.Context, d *store.WeeklyDigest, messageID *int64) error
	InsurancePolicies(ctx context.Context) ([]domain.InsurancePolicy, error)
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	MaintenanceReminderStates(ctx context.Context, items []domain.MaintenanceItem, today string) ([]store.MaintenanceReminderState, error)
	PrepareReminder(ctx context.Context, lease string, car domain.Car, chatID int64, now time.Time, i store.ReminderIntent) (*store.ReminderAttempt, error)
	PrepareReminderBatch(ctx context.Context, lease string, car domain.Car, chatID int64, now time.Time, intents []store.ReminderIntent) ([]*store.ReminderAttempt, error)
	PruneReminderOutbox(ctx context.Context, lease string) error
	RecoverReminderOutbox(ctx context.Context, lease string) error
	ReminderDeliveries(ctx context.Context) ([]domain.ReminderDelivery, error)
	Supplies(ctx context.Context) ([]domain.Supply, error)
	UncertainMileage(ctx context.Context, date string) (bool, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
}
