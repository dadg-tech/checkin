package garagemcp

import (
	"context"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// garageStore is the account-level persistence port consumed by garagemcp.
type garageStore interface {
	ActiveCarScope(ctx context.Context, userID domain.UserID) (domain.CarScope, error)
	ArchiveCar(ctx context.Context, userID domain.UserID, carID domain.CarID) error
	AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error)
	CarScope(ctx context.Context, userID domain.UserID, carID domain.CarID) (domain.CarScope, error)
	Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error)
	MCPCreateCar(ctx context.Context, userID domain.UserID, input domain.CarSetup, key string, grant store.MCPCarGrant) (domain.CarID, bool, error)
	MCPOAuthCars(ctx context.Context, digest []byte) (store.MCPCarGrant, error)
	MCPTokenAccess(ctx context.Context, digest []byte, now time.Time) (domain.UserID, store.MCPScopes, error)
	RecordAnalyticsActivity(ctx context.Context, userID domain.UserID, now time.Time) error
	UnarchiveCar(ctx context.Context, userID domain.UserID, carID domain.CarID) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// garageCarStore is the car-scoped persistence port consumed by garagemcp.
type garageCarStore interface {
	Car(ctx context.Context) (domain.Car, error)
	CarPassport(ctx context.Context) (domain.CarPassport, error)
	CompareExpenses(ctx context.Context, from, to, compareFrom, compareTo string, categoryFilter *domain.Category) (domain.CompareResult, error)
	CreateIssueWithKey(ctx context.Context, issue domain.CarIssue, key string, zones ...domain.ServiceZone) (domain.CarIssue, bool, error)
	CreateReadingWithKey(ctx context.Context, km int64, date, key string) (domain.Reading, bool, error)
	CreateReminder(ctx context.Context, title, date, key string) (int64, bool, error)
	CreateServiceLog(ctx context.Context, input domain.CreateServiceLogInput, key string) (store.ServiceLogResult, bool, error)
	Currency(ctx context.Context) (string, error)
	Expenses(ctx context.Context, month string) ([]domain.Expense, error)
	ExpensesForExport(ctx context.Context, month, from, to string, category *domain.Category) ([]domain.Expense, error)
	FinishOnboarding(ctx context.Context, input domain.OnboardingInput, today, latestDate string) error
	ForecastAt(ctx context.Context, today string) (domain.Forecast, error)
	FuelHistory(ctx context.Context, from, to string) (domain.FuelHistory, error)
	Inspections(ctx context.Context) ([]domain.Inspection, error)
	InsurancePolicies(ctx context.Context) ([]domain.InsurancePolicy, error)
	Issues(ctx context.Context, status string) ([]domain.CarIssue, error)
	MCPAddExpense(ctx context.Context, changes store.ExpenseChanges, key string) (int64, bool, error)
	MCPAddInstalledPart(ctx context.Context, input store.PartInput, key string) (string, bool, error)
	MCPAddInsurancePolicy(ctx context.Context, input domain.InsurancePolicyInput, key string) (int64, bool, error)
	MCPAddMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones []domain.ServiceZone, key string) (int64, bool, error)
	MCPAddPartCandidate(ctx context.Context, input store.PartCandidateInput, key string) (string, bool, error)
	MCPAddSymptom(ctx context.Context, entry domain.Symptom, key string, zones []domain.ServiceZone) (int64, bool, error)
	MCPAddTireChangeover(ctx context.Context, change domain.TireChangeoverInput, key string) (int64, bool, error)
	MCPAddWarranty(ctx context.Context, input domain.WarrantyInput, key, today string) (string, bool, error)
	MCPAttachUploaded(ctx context.Context, ticketDigest, fileHash []byte, targetType string, targetID int64, key string, now time.Time) (int64, bool, error)
	MCPAttachmentList(ctx context.Context, f store.MCPAttachmentFilter) ([]store.MCPAttachmentRow, bool, error)
	MCPCommitImport(ctx context.Context, importID int64, skipRows []int, key string) (store.MCPImportStatus, bool, error)
	MCPCompleteInspection(ctx context.Context, templateID int64, failed []int, key, today string) (int64, bool, error)
	MCPCompleteMaintenance(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, today string) (int64, bool, error)
	MCPCreateAttachmentPreviews(ctx context.Context, tokenDigest []byte, items []store.MCPAttachmentPreviewTicket, now time.Time) error
	MCPCreateInspectionChecklist(ctx context.Context, checklist domain.Checklist, key string) (int64, bool, error)
	MCPDeleteAttachment(ctx context.Context, id int64, key string) (int64, bool, error)
	MCPDeleteExpense(ctx context.Context, id int64, key string) (int64, bool, error)
	MCPDeleteReminder(ctx context.Context, id int64, key string) (int64, bool, error)
	MCPDeleteServiceLog(ctx context.Context, id int64, key string) (int64, bool, error)
	MCPImportStatus(ctx context.Context, importID int64) (store.MCPImportStatus, error)
	MCPMarkPartPurchased(ctx context.Context, id string, serviceLogID *int64, amount *domain.Kopecks, key string) (string, bool, error)
	MCPPostponeMaintenance(ctx context.Context, id int64, input domain.PostponeMaintenanceInput, key, today string) (int64, bool, error)
	MCPPreviewImport(ctx context.Context, rows []store.MCPImportInputRow) (store.MCPImportStatus, error)
	MCPRecordHistory(ctx context.Context, recordType string, id int64) (store.RecordHistory, error)
	MCPReopenIssue(ctx context.Context, id int64, key string) (int64, bool, error)
	MCPResolveIssue(ctx context.Context, id int64, input domain.ResolveIssueInput, key, today string) (int64, bool, error)
	MCPRestoreAttachment(ctx context.Context, id int64, key string) (int64, bool, error)
	MCPRestoreRecord(ctx context.Context, recordType string, id int64, key string) (int64, bool, error)
	MCPRollbackImport(ctx context.Context, importID int64, key string) (store.MCPImportStatus, bool, error)
	MCPSetOwnershipDetails(ctx context.Context, ownership domain.CarOwnership, key string) (int64, bool, error)
	MCPUpdateCar(ctx context.Context, patch store.MCPCarChanges, key string) (int64, bool, error)
	MCPUpdateCarPassport(ctx context.Context, patch domain.CarPassportDetailsChanges, key string) (int64, bool, error)
	MCPUpdateExpense(ctx context.Context, id int64, patch store.ExpenseChanges, key string) (int64, bool, error)
	MCPUpdateInsurancePolicy(ctx context.Context, id int64, patch domain.InsurancePolicyChanges, key string) (int64, bool, error)
	MCPUpdateIssue(ctx context.Context, id int64, patch store.MCPIssuePatch, key string) (int64, bool, error)
	MCPUpdateMaintenance(ctx context.Context, id int64, patch store.MCPMaintenancePatch, key, today string) (int64, bool, error)
	MCPUpdateOdometerReading(ctx context.Context, id int64, patch store.ReadingChanges, key, today string) (int64, bool, error)
	MCPUpdatePart(ctx context.Context, id string, patch store.MCPPartPatch, key string) (string, bool, error)
	MCPUpdateReminder(ctx context.Context, id int64, patch store.MCPReminderPatch, key, today string) (int64, bool, error)
	MCPUpdateServiceLog(ctx context.Context, id int64, patch store.ServiceLogChanges, key, today string) (int64, bool, error)
	MCPUpdateSymptom(ctx context.Context, id int64, patch store.MCPSymptomPatch, key string) (int64, bool, error)
	MCPUpdateTireSet(ctx context.Context, season domain.TireSeason, details domain.TireSetDetails, key string) (int64, bool, error)
	MCPUpdateWarranty(ctx context.Context, id string, patch store.MCPWarrantyPatch, key, today string) (string, bool, error)
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	MarketWatch(ctx context.Context) (*store.MarketWatch, error)
	MonthlyExpenses(ctx context.Context, month time.Time) ([]domain.MonthlyExpensePoint, error)
	PartsPlan(ctx context.Context) ([]store.PartCandidate, error)
	PendingReminders(ctx context.Context, limit int) ([]store.PendingReminder, error)
	PrepareMCPAttachment(ctx context.Context, tokenDigest, ticketDigest []byte, key string, file store.MCPAttachmentUploadFile, now time.Time) (time.Time, error)
	PrepareMCPCover(ctx context.Context, token, ticket, hash []byte, key string, now time.Time) error
	Readings(ctx context.Context) ([]domain.Reading, error)
	Search(ctx context.Context, filter domain.SearchFilter) (domain.SearchResult, error)
	ServiceBook(ctx context.Context) (store.ServiceBook, error)
	ServiceLogs(ctx context.Context) ([]domain.ServiceLog, error)
	ServiceMap(ctx context.Context) (store.ServiceMap, error)
	SummaryForPeriod(ctx context.Context, month string, period domain.SummaryPeriod) (domain.Summary, error)
	Supplies(ctx context.Context) ([]domain.Supply, error)
	Symptom(ctx context.Context, id int64) (domain.Symptom, error)
	Symptoms(ctx context.Context) ([]domain.Symptom, error)
	TimelinePage(ctx context.Context, year string, limit, offset int) (store.TimelinePage, error)
	Tires(ctx context.Context) (domain.Tires, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
}

// garageCarReadStore is the read-only subset of garageCarStore used by MCP
// read tools and resources. Adapter assembly still passes garageCarStore.
type garageCarReadStore interface {
	Car(ctx context.Context) (domain.Car, error)
	CarPassport(ctx context.Context) (domain.CarPassport, error)
	CompareExpenses(ctx context.Context, from, to, compareFrom, compareTo string, categoryFilter *domain.Category) (domain.CompareResult, error)
	Currency(ctx context.Context) (string, error)
	ExpensesForExport(ctx context.Context, month, from, to string, category *domain.Category) ([]domain.Expense, error)
	ForecastAt(ctx context.Context, today string) (domain.Forecast, error)
	FuelHistory(ctx context.Context, from, to string) (domain.FuelHistory, error)
	Inspections(ctx context.Context) ([]domain.Inspection, error)
	Issues(ctx context.Context, status string) ([]domain.CarIssue, error)
	MCPImportStatus(ctx context.Context, importID int64) (store.MCPImportStatus, error)
	MCPRecordHistory(ctx context.Context, recordType string, id int64) (store.RecordHistory, error)
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	MarketWatch(ctx context.Context) (*store.MarketWatch, error)
	MonthlyExpenses(ctx context.Context, month time.Time) ([]domain.MonthlyExpensePoint, error)
	PartsPlan(ctx context.Context) ([]store.PartCandidate, error)
	PendingReminders(ctx context.Context, limit int) ([]store.PendingReminder, error)
	Readings(ctx context.Context) ([]domain.Reading, error)
	Search(ctx context.Context, filter domain.SearchFilter) (domain.SearchResult, error)
	ServiceBook(ctx context.Context) (store.ServiceBook, error)
	ServiceMap(ctx context.Context) (store.ServiceMap, error)
	SummaryForPeriod(ctx context.Context, month string, period domain.SummaryPeriod) (domain.Summary, error)
	Symptoms(ctx context.Context) ([]domain.Symptom, error)
	TimelinePage(ctx context.Context, year string, limit, offset int) (store.TimelinePage, error)
	Tires(ctx context.Context) (domain.Tires, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
}
