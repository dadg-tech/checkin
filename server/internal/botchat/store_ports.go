package botchat

import (
	"context"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// botchatStore is the account-level persistence port consumed by botchat.
type botchatStore interface {
	AdmitTelegramUser(ctx context.Context, telegramID int64, name, code string) (domain.User, error)
	AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error)
	CarScope(ctx context.Context, userID domain.UserID, carID domain.CarID) (domain.CarScope, error)
	Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error)
	ClaimTelegramMessage(ctx context.Context, chatID int64, messageID int) (bool, error)
	EnsureUserWithDefaultCar(ctx context.Context, telegramID int64, displayName string) (domain.User, error)
	MarkTelegramMenuConfigured(ctx context.Context, chatID int64, userID domain.UserID, showPicker bool) error
	RecordAnalyticsActivity(ctx context.Context, userID domain.UserID, now time.Time) error
	RecordRetentionInteraction(ctx context.Context, userID domain.UserID, carID domain.CarID, event, flow, target string, now time.Time)
	RecordRetentionNotificationOpened(ctx context.Context, userID domain.UserID, carID domain.CarID, ref string, messageID int64, now time.Time) context.Context
	SaveTelegramState(ctx context.Context, st domain.TelegramChatState) error
	SkipTelegramMessage(ctx context.Context, chatID int64, messageID int) error
	TelegramMessageProcessed(ctx context.Context, chatID int64, messageID int) (bool, error)
	TelegramState(ctx context.Context, chatID int64) (domain.TelegramChatState, error)
	UpdateNotifications(ctx context.Context, userID domain.UserID, patch domain.NotificationSettingsPatch) (domain.NotificationSettings, error)
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// botchatCar is the car-scoped persistence port consumed by botchat.
type botchatCar interface {
	ActRecommendation(ctx context.Context, key string, action domain.RecommendationAction, now time.Time) error
	ActiveParking(ctx context.Context) (*domain.ParkingSession, error)
	AttachTelegramFile(ctx context.Context, state domain.TelegramChatState, attachment domain.Attachment) (domain.Attachment, error)
	Attachment(ctx context.Context, id int64) (domain.Attachment, error)
	AttachmentsForExpense(ctx context.Context, expenseID int64) ([]domain.Attachment, error)
	AttachmentsForServiceLog(ctx context.Context, serviceLogID int64) ([]domain.Attachment, error)
	BankRules(ctx context.Context) (map[string]domain.Category, error)
	BMWClub(ctx context.Context, now time.Time) (store.BMWClubReport, error)
	Car(ctx context.Context) (domain.Car, error)
	CarPassport(ctx context.Context) (domain.CarPassport, error)
	CompleteMaintenanceVersion(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, version string) (store.CompleteMaintenanceResult, bool, error)
	ConfirmInboundDraftByToken(ctx context.Context, token string) (domain.Expense, bool, error)
	ConfirmRecurringTemplate(ctx context.Context, id int64, key, expectedDueDate, expectedRevision string, now time.Time, selections ...int64) (expenseID int64, created bool, err error)
	CreateStoLink(ctx context.Context, input store.StoLinkInput) (store.StoLink, error)
	CreateSymptom(ctx context.Context, entry domain.Symptom, key string, zones ...domain.ServiceZone) (domain.Symptom, bool, error)
	CreateTelegramReminder(ctx context.Context, chatID int64, messageID int, title, date, today string) error
	Currency(ctx context.Context) (string, error)
	DeleteTelegramAttachment(ctx context.Context, chatID, id int64) (string, error)
	DeleteTelegramExpense(ctx context.Context, chatID, id int64) ([]string, error)
	DismissInboundDraftByToken(ctx context.Context, token string) error
	DismissMissedFuel(ctx context.Context, id int64, now time.Time) error
	ExpenseByID(ctx context.Context, id int64) (domain.Expense, error)
	Expenses(ctx context.Context, month string) ([]domain.Expense, error)
	ExpensesForExport(ctx context.Context, month, from, to string, category *domain.Category) ([]domain.Expense, error)
	FinishParking(ctx context.Context, id int64, now time.Time) (domain.ParkingSession, error)
	InsurancePolicies(ctx context.Context) ([]domain.InsurancePolicy, error)
	Issues(ctx context.Context, status string) ([]domain.CarIssue, error)
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	MissedFuel(ctx context.Context, id int64) (store.MissedFuelReminder, error)
	ParkingByID(ctx context.Context, id int64) (domain.ParkingSession, error)
	ParkingPhotoFile(ctx context.Context, id int64) (store.ParkingPhotoFile, error)
	Parts(ctx context.Context) ([]store.InstalledPart, error)
	Photo(ctx context.Context) (path, contentType *string, err error)
	RecentAgreedEstimate(ctx context.Context) (store.AgreedEstimate, bool, error)
	RecentExpenses(ctx context.Context, limit int) ([]domain.Expense, error)
	Recommendations(ctx context.Context, now time.Time) (domain.RecommendationList, error)
	RecentServiceLogs(ctx context.Context, limit int) ([]domain.ServiceLog, error)
	RecordParkingExpense(ctx context.Context, id, amountKopecks int64, date, comment, key string, now time.Time) (domain.ParkingSession, domain.Expense, bool, error)
	RenewInsurancePolicy(ctx context.Context, id int64, expectedEnd string) (domain.InsurancePolicy, error)
	RetrofitProjects(ctx context.Context) ([]store.RetrofitProject, error)
	ReviewEstimate(ctx context.Context, text string, now time.Time) (store.EstimateReview, error)
	SaveImportedPartCandidate(ctx context.Context, id string, p store.PartCandidateInput) error
	SaveMissedFuel(ctx context.Context, id int64, amount *domain.Kopecks, chatID int64, messageID int) (domain.Expense, bool, error)
	SaveTelegramDraft(ctx context.Context, state domain.TelegramChatState, messageID int) error
	SaveTelegramExpenseWithStatus(ctx context.Context, state domain.TelegramChatState, messageID int, expense domain.Expense, key string, templateID *int64, receipt *domain.Attachment, next *domain.TelegramChatState) (domain.Expense, bool, error)
	SaveTelegramIntake(ctx context.Context, chatID int64, messageID int, data domain.IntakeData, attachment *domain.Attachment) (domain.IntakeCommitResult, error)
	SaveTelegramPhotoReading(ctx context.Context, chatID int64, messageID int, km int64, date string, followUp bool) (domain.Reading, domain.Car, error)
	SaveTelegramReading(ctx context.Context, chatID int64, messageID int, km int64, date string) (domain.Reading, domain.Car, error)
	SaveTelegramSymptom(ctx context.Context, state domain.TelegramChatState, messageID int, entry domain.Symptom, size int64) (domain.Symptom, error)
	ServiceLogByID(ctx context.Context, id int64) (domain.ServiceLog, error)
	ServiceLogs(ctx context.Context) ([]domain.ServiceLog, error)
	ServiceMap(ctx context.Context) (store.ServiceMap, error)
	SetParkingPhoto(ctx context.Context, id int64, photo store.ParkingPhotoFile, now time.Time) (domain.ParkingSession, string, error)
	SetParkingPhotoWithNote(ctx context.Context, id int64, photo store.ParkingPhotoFile, note string, now time.Time) (domain.ParkingSession, string, error)
	SkipRecurringTemplate(ctx context.Context, id int64, expectedDueDate, expectedRevision string, now time.Time) (domain.ExpenseTemplate, error)
	SnoozeDeliveredReminders(ctx context.Context, messageID int64, today string) (store.ReminderSnooze, error)
	SnoozeReminder(ctx context.Context, itemID int64, version, date string) error
	StartParking(ctx context.Context, in domain.StartParkingInput, photo *store.ParkingPhotoFile, now time.Time) (domain.ParkingSession, string, error)
	SummaryForPeriod(ctx context.Context, month string, period domain.SummaryPeriod) (domain.Summary, error)
	Symptom(ctx context.Context, id int64) (domain.Symptom, error)
	Symptoms(ctx context.Context) ([]domain.Symptom, error)
	TemplateByID(ctx context.Context, id int64) (domain.ExpenseTemplate, error)
	Templates(ctx context.Context) ([]domain.ExpenseTemplate, error)
	UndoTelegramIntake(ctx context.Context, chatID, batchID int64) (domain.UndoIntakeResult, error)
	UpdateParking(ctx context.Context, id int64, in domain.UpdateParkingInput, now time.Time) (domain.ParkingSession, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
	WarrantyAttachment(ctx context.Context, id int64) (domain.Attachment, error)
}
