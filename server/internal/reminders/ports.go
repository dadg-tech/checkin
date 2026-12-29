package reminders

import (
	"context"
	"time"

	app "checkin/server/internal/app/reminders"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// StorePort is the account, reminder-job and AI-digest persistence port used
// by the reminder service.
type StorePort interface {
	RenewDADGPay(context.Context, domain.UserID)
	ActiveCarScopes(ctx context.Context) ([]domain.CarScope, error)
	AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error)
	CarScope(ctx context.Context, userID domain.UserID, carID domain.CarID) (domain.CarScope, error)
	ClaimDueParkingWarnings(ctx context.Context, now time.Time, limit int, available ...domain.NotificationChannel) ([]store.DueParkingWarning, error)
	ClaimReminderJob(ctx context.Context, job store.ReminderJob, now time.Time) (store.ReminderJob, bool, error)
	ConfirmParkingWarningSent(ctx context.Context, id int64, claimToken string, sentAt time.Time) error
	DueReminderJobs(ctx context.Context, now time.Time) ([]store.ReminderJob, error)
	FinishReminderJob(ctx context.Context, job store.ReminderJob, next time.Time) error
	GetAIDigestInsight(ctx context.Context, carID domain.CarID, kind, periodKey string) (string, error)
	NextReminderRun(ctx context.Context, job store.ReminderJob, now, reportAt time.Time) (time.Time, error)
	PruneAIDigestInsights(ctx context.Context, olderThanISO string) (int64, error)
	DueTokenExpiryWarnings(ctx context.Context, now time.Time) ([]store.TokenExpiryWarning, error)
	RecordParkingDelivery(ctx context.Context, w store.DueParkingWarning, channel domain.NotificationChannel) error
	RecordTokenExpiryWarningSent(ctx context.Context, warning store.TokenExpiryWarning, now time.Time) error
	RecordRetentionNotificationSent(ctx context.Context, userID domain.UserID, carID domain.CarID, kind, ref, target string, messageID int64, now time.Time)
	ReleaseParkingWarning(ctx context.Context, id int64, claimToken string) error
	ReleaseReminderJob(ctx context.Context, job store.ReminderJob) error
	RenewReminderJob(ctx context.Context, job store.ReminderJob) error
	SaveAIDigestInsight(ctx context.Context, carID domain.CarID, kind, periodKey, summary string) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// CarPort is the car-scoped persistence port used by reminder flows.
type CarPort interface {
	app.CheckStore
	app.DeliveryStore[*store.ReminderAttempt]
	Car(ctx context.Context) (domain.Car, error)
	ClaimMissedFuel(ctx context.Context, now time.Time) (*store.MissedFuelReminder, error)
	ClaimMonthlyReport(ctx context.Context, now time.Time) (*store.MonthlyReport, error)
	ClaimWeeklyDigest(ctx context.Context, now time.Time) (*store.WeeklyDigest, error)
	ClaimedParkingWarning(ctx context.Context, id int64, claimToken string) (domain.ParkingSession, error)
	Currency(ctx context.Context) (string, error)
	FinishMissedFuel(ctx context.Context, id int64, messageID *int64) error
	FinishMonthlyReport(ctx context.Context, report *store.MonthlyReport, messageID *int64) error
	FinishWeeklyDigest(ctx context.Context, d *store.WeeklyDigest, messageID *int64) error
	MarkRecommendationsNotified(ctx context.Context, keys []string, now time.Time) error
	Recommendations(ctx context.Context, now time.Time) (domain.RecommendationList, error)
	ReminderDeliveries(ctx context.Context) ([]domain.ReminderDelivery, error)
}
