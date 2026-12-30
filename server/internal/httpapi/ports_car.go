package httpapi

import (
	"context"
	"crypto/sha256"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
)

// carVehicleRepo is the vehicle read port used by cross-cutting checks.
type carVehicleRepo interface {
	Car(ctx context.Context) (domain.Car, error)
}

// garageCarRepo is the garage persistence port consumed by vehicle handlers.
type garageCarRepo interface {
	ActiveParking(ctx context.Context) (*domain.ParkingSession, error)
	Attachment(ctx context.Context, id int64) (domain.Attachment, error)
	AttachmentsForExpense(ctx context.Context, expenseID int64) ([]domain.Attachment, error)
	AttachmentsForServiceLog(ctx context.Context, serviceLogID int64) ([]domain.Attachment, error)
	Car(ctx context.Context) (domain.Car, error)
	CarCheatSheet(ctx context.Context) (domain.CarCheatSheet, error)
	CarPassport(ctx context.Context) (domain.CarPassport, error)
	CreateReadingIdempotent(ctx context.Context, km int64, date, key string, requestHash [32]byte) (domain.Reading, bool, error)
	CreateSymptomWithReceipt(ctx context.Context, entry domain.Symptom, key string, requestHash [32]byte, size int64, zones ...domain.ServiceZone) (domain.Symptom, bool, error)
	DeleteAttachment(ctx context.Context, id int64) (string, error)
	DeleteRecallCheck(ctx context.Context, campaignID string) error
	DeleteSymptom(ctx context.Context, id int64) (string, error)
	FinishOnboarding(ctx context.Context, input domain.OnboardingInput, today, latestDate string) error
	FinishParking(ctx context.Context, id int64, now time.Time) (domain.ParkingSession, error)
	FinishTrip(ctx context.Context, id, km int64, offsetMinutes *int) (store.Trip, error)
	History(ctx context.Context, year string) (store.CarHistory, error)
	IngestTelemetry(ctx context.Context, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error)
	IngestOBDTrip(ctx context.Context, trip domain.OBDTripIngest) (*domain.StoredOBDTrip, bool, error)
	OBDTrip(ctx context.Context, id int64) (*domain.StoredOBDTripDetail, error)
	OBDTrips(ctx context.Context, limit int) ([]domain.StoredOBDTrip, error)
	ParkingPhotoFile(ctx context.Context, id int64) (store.ParkingPhotoFile, error)
	Photo(ctx context.Context) (path, contentType *string, err error)
	Readings(ctx context.Context) ([]domain.Reading, error)
	RecallChecks(ctx context.Context) ([]domain.CarRecallCheck, error)
	ReplacePhoto(ctx context.Context, path, contentType *string, sizes ...int64) (domain.Car, *string, error)
	ReplaceStudioPhoto(ctx context.Context, path, contentType string, lights []domain.StudioLight, size int64) (domain.Car, *string, error)
	SaveAttachment(ctx context.Context, a domain.Attachment, key string, digest []byte) (domain.Attachment, bool, error)
	SaveCarCheatSheet(ctx context.Context, sheet domain.CarCheatSheet) (domain.CarCheatSheet, error)
	SaveCarPassportDocument(ctx context.Context, passport domain.CarPassport, patch domain.CarPassportDetailsChanges, ownership *domain.CarOwnership, profile *domain.CarProfileInput) error
	SaveOwnershipDetails(ctx context.Context, ownership domain.CarOwnership) error
	SaveParkingExpense(ctx context.Context, id int64, in domain.RecordParkingExpenseInput, key string, now time.Time) (domain.ParkingSession, domain.Expense, bool, error)
	SaveRecallCheck(ctx context.Context, campaignID string, status domain.RecallCheckStatus) (domain.CarRecallCheck, error)
	SetParkingPhoto(ctx context.Context, id int64, photo store.ParkingPhotoFile, now time.Time) (domain.ParkingSession, string, error)
	StartParking(ctx context.Context, in domain.StartParkingInput, photo *store.ParkingPhotoFile, now time.Time) (domain.ParkingSession, string, error)
	AutoFinishTrip(ctx context.Context, km int64, offsetMinutes *int, key string) (store.Trip, error)
	AutoStartTrip(ctx context.Context, input store.StartTripInput, key string) (store.Trip, bool, error)
	EVSummary(ctx context.Context, from, to string) (store.EVSummary, error)
	StartTrip(ctx context.Context, input store.StartTripInput, key string) (store.Trip, bool, error)
	Symptom(ctx context.Context, id int64) (domain.Symptom, error)
	Symptoms(ctx context.Context) ([]domain.Symptom, error)
	TripExpenses(ctx context.Context, id int64) ([]domain.Expense, error)
	TripReport(ctx context.Context, purpose domain.TripPurpose, from, to string) (store.TripReport, error)
	TripSplit(ctx context.Context, id int64, input *store.TripSplitInput) (store.TripSplitReport, error)
	Trips(ctx context.Context, activeOnly bool) ([]store.Trip, error)
	UpdateTrip(ctx context.Context, id int64, input store.TripUpdateInput) (store.Trip, error)
	UpdateCarWithLights(ctx context.Context, explicit *string, lights *[]domain.StudioLight, apply func(*domain.Car) error) (domain.Car, error)
	UpdateParking(ctx context.Context, id int64, in domain.UpdateParkingInput, now time.Time) (domain.ParkingSession, error)
}

// financeCarRepo is the finance persistence port consumed by expense,
// receipt, bank and analytics handlers.
type financeCarRepo interface {
	Attachment(ctx context.Context, id int64) (domain.Attachment, error)
	BankHistory(ctx context.Context, from, to string) (domain.BankHistory, error)
	Car(ctx context.Context) (domain.Car, error)
	CompareExpenses(ctx context.Context, from, to, compareFrom, compareTo string, categoryFilter *domain.Category) (domain.CompareResult, error)
	ConfirmCSV(ctx context.Context, file domain.CSVFile, choice domain.CSVConfirmation) (domain.CSVReport, error)
	CreateExpenseWithReceipt(ctx context.Context, e domain.Expense, key string, templateID *int64, file *domain.Attachment, expectedServicePayments *int, requestHash [32]byte, inboundDraftID *int64) (domain.Expense, bool, error)
	CreateReceiptExpenses(ctx context.Context, key string, digest [sha256.Size]byte, expenses []domain.Expense) ([]domain.Expense, bool, error)
	Currency(ctx context.Context) (string, error)
	DeleteExpenseWithAttachments(ctx context.Context, id int64) ([]string, error)
	ExpenseByID(ctx context.Context, id int64) (domain.Expense, error)
	ExpenseByKey(ctx context.Context, key string) (domain.Expense, error)
	ExpenseIDByOFDFiscalKey(ctx context.Context, key string) (int64, bool, error)
	Expenses(ctx context.Context, month string) ([]domain.Expense, error)
	ExpensesForExport(ctx context.Context, month, from, to string, category *domain.Category) ([]domain.Expense, error)
	FuelHistory(ctx context.Context, from, to string) (domain.FuelHistory, error)
	ImportBankStatement(ctx context.Context, key string, items []domain.BankItem, review *domain.BankReconciliation) (domain.BankResult, error)
	ImportExpenses(ctx context.Context, items []domain.Expense, skipDuplicates bool) (domain.CSVImportResult, error)
	MonthlyExpenses(ctx context.Context, month time.Time) ([]domain.MonthlyExpensePoint, error)
	MonthlyReport(ctx context.Context, month, now time.Time) (*store.MonthlyReport, error)
	MonthlyReportHistory(ctx context.Context, through time.Time) ([]domain.MonthlyReportHistoryEntry, error)
	MonthlyOverview(ctx context.Context, month string) (domain.Summary, []domain.Expense, error)
	PreviewCSV(ctx context.Context, file domain.CSVFile) (domain.CSVPreview, error)
	Search(ctx context.Context, filter domain.SearchFilter) (domain.SearchResult, error)
	SummaryForPeriod(ctx context.Context, month string, period domain.SummaryPeriod) (domain.Summary, error)
	UndoBank(ctx context.Context, id int64) error
	UpdateExpenseChecked(ctx context.Context, id int64, completion *domain.FuelCompletionCheck, apply func(*domain.Expense) error) (domain.Expense, error)
}

type maintenanceScheduleRepo interface {
	ActRecommendation(ctx context.Context, key string, action domain.RecommendationAction, now time.Time) error
	AssignMaintenance(ctx context.Context, id int64, assignedUserID *domain.UserID, today string) (domain.MaintenanceItem, error)
	CompleteMaintenance(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, today string, attachment *domain.Attachment) (store.CompleteMaintenanceResult, bool, error)
	CreateMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones ...domain.ServiceZone) (domain.MaintenanceItem, error)
	CreateServiceLog(ctx context.Context, input domain.CreateServiceLogInput, key string) (store.ServiceLogResult, bool, error)
	CreateUnscheduledMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones ...domain.ServiceZone) (domain.MaintenanceItem, error)
	DeleteMaintenance(ctx context.Context, id int64) error
	DeleteServiceLogWithAttachments(ctx context.Context, id int64) ([]string, error)
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	MaintenanceAssignees(ctx context.Context) ([]domain.RecordAuthor, error)
	MaintenanceServiceHistory(ctx context.Context, today string) ([]domain.ServiceCompletion, error)
	PostponeMaintenance(ctx context.Context, id int64, input domain.PostponeMaintenanceInput, today string) (domain.MaintenanceItem, error)
	Recommendations(ctx context.Context, now time.Time) (domain.RecommendationList, error)
	ServiceBook(ctx context.Context) (store.ServiceBook, error)
	ServiceLogs(ctx context.Context) ([]domain.ServiceLog, error)
	ServiceMap(ctx context.Context) (store.ServiceMap, error)
	SetServiceZones(ctx context.Context, target string, id int64, zones []domain.ServiceZone) error
	SubsystemSummary(ctx context.Context, items []domain.MaintenanceItem) (domain.VehicleSubsystemSummary, error)
	UpdateMaintenance(ctx context.Context, id int64, today string, apply func(*domain.MaintenanceItem)) (domain.MaintenanceItem, error)
}

type workOrderRepo interface {
	CommitWorkOrder(ctx context.Context, input store.WorkOrderInput, key, today string) (store.WorkOrderResult, bool, error)
	CreateRetrofitProject(ctx context.Context, input store.RetrofitProjectInput, key string) (store.RetrofitProject, bool, error)
	CreateWorkshop(ctx context.Context, input domain.WorkshopInput) (domain.WorkshopSummary, error)
	DeleteRetrofitProject(ctx context.Context, id int64) error
	DeleteWorkshop(ctx context.Context, id int64) error
	Estimates(ctx context.Context) ([]store.AgreedEstimate, error)
	PatchWorkshop(ctx context.Context, id int64, apply func(*domain.WorkshopInput)) (domain.WorkshopSummary, error)
	RetrofitProjects(ctx context.Context) ([]store.RetrofitProject, error)
	SaveEstimate(ctx context.Context, input store.SaveEstimateInput, key string) (store.AgreedEstimate, bool, error)
	UpdateRetrofitProject(ctx context.Context, id int64, input store.RetrofitProjectInput, version int64) (store.RetrofitProject, error)
	WorkOrder(ctx context.Context, expenseID int64) (store.WorkOrderRecord, error)
	Workshops(ctx context.Context, today string) ([]domain.WorkshopSummary, error)
}

type partsWarrantyRepo interface {
	CreateSupply(ctx context.Context, input domain.CreateSupplyInput, key string) (domain.Supply, bool, error)
	DeletePart(ctx context.Context, id string) error
	DeletePartCandidate(ctx context.Context, id string) error
	DeleteWarranty(ctx context.Context, id string) error
	Parts(ctx context.Context) ([]store.InstalledPart, error)
	PartsPlan(ctx context.Context) ([]store.PartCandidate, error)
	SavePart(ctx context.Context, id string, p store.PartInput) error
	SavePartCandidate(ctx context.Context, id string, p store.PartCandidateInput) error
	SaveWarranty(ctx context.Context, id string, w domain.WarrantyInput, today string) error
	Supplies(ctx context.Context) ([]domain.Supply, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
}

type issuesInspectionsRepo interface {
	CreateInspection(ctx context.Context, t domain.InspectionTemplate, failed []int, key string) (domain.Inspection, bool, error)
	CreateInspectionTemplate(ctx context.Context, checklist domain.Checklist, key string) (domain.InspectionTemplate, bool, error)
	CreateIssue(ctx context.Context, issue domain.CarIssue, zones ...domain.ServiceZone) (domain.CarIssue, error)
	DeleteInspectionTemplate(ctx context.Context, id int64) error
	DeleteIssue(ctx context.Context, id int64) error
	InspectionTemplates(ctx context.Context) ([]domain.InspectionTemplate, error)
	Inspections(ctx context.Context) ([]domain.Inspection, error)
	Issues(ctx context.Context, status string) ([]domain.CarIssue, error)
	ResolveIssue(ctx context.Context, id int64, input domain.ResolveIssueInput, key, today string) (store.ResolveIssueResult, bool, error)
	UpdateInspectionTemplate(ctx context.Context, t domain.InspectionTemplate) (domain.InspectionTemplate, error)
	UpdateIssue(ctx context.Context, id int64, apply func(*domain.CarIssue)) (domain.CarIssue, error)
}

type policiesIncidentsRepo interface {
	AddIncidentCaseFile(ctx context.Context, caseID int64, file domain.IncidentCaseFile) (domain.IncidentCaseFile, error)
	CreateIncidentCase(ctx context.Context, input domain.IncidentCaseInput) (domain.IncidentCase, error)
	CreateInsurancePolicy(ctx context.Context, input domain.InsurancePolicyInput) (domain.InsurancePolicy, error)
	DeleteIncidentCase(ctx context.Context, id int64) ([]string, error)
	DeleteIncidentCaseFile(ctx context.Context, caseID, fileID int64) (string, error)
	IncidentCase(ctx context.Context, id int64) (domain.IncidentCase, error)
	IncidentCaseFile(ctx context.Context, caseID, fileID int64) (domain.IncidentCaseFile, error)
	IncidentCaseFiles(ctx context.Context, caseID int64) ([]domain.IncidentCaseFile, error)
	IncidentCases(ctx context.Context) ([]domain.IncidentCase, error)
	IncidentDossier(ctx context.Context, id int64) (domain.IncidentDossier, error)
	InsurancePolicies(ctx context.Context) ([]domain.InsurancePolicy, error)
	UpdateIncidentCase(ctx context.Context, id int64, input domain.IncidentCaseInput) (domain.IncidentCase, error)
	UpdateInsurancePolicy(ctx context.Context, id int64, input domain.InsurancePolicyInput) (domain.InsurancePolicy, error)
}

type tiresRepo interface {
	SaveTireChangeover(ctx context.Context, id int64, change domain.TireChangeoverInput) error
	Tires(ctx context.Context) (domain.Tires, error)
	UpdateTireSet(ctx context.Context, season domain.TireSeason, details domain.TireSetDetails) error
}

type templatesRemindersRepo interface {
	ConfirmRecurringTemplate(ctx context.Context, id int64, key, expectedDueDate, expectedRevision string, now time.Time, selections ...int64) (expenseID int64, created bool, err error)
	CreateTemplateWithKey(ctx context.Context, t domain.ExpenseTemplate, key string) (domain.ExpenseTemplate, bool, error)
	DeleteTemplate(ctx context.Context, id int64) error
	ReminderDeliveries(ctx context.Context) ([]domain.ReminderDelivery, error)
	SkipRecurringTemplate(ctx context.Context, id int64, expectedDueDate, expectedRevision string, now time.Time) (domain.ExpenseTemplate, error)
	TemplateByKey(ctx context.Context, key string) (domain.ExpenseTemplate, error)
	Templates(ctx context.Context) ([]domain.ExpenseTemplate, error)
	UpdateTemplate(ctx context.Context, id int64, apply func(*domain.ExpenseTemplate) error) (domain.ExpenseTemplate, error)
}

// aiCarRepo is the read port used by AI context builders.
type aiCarRepo interface {
	BMWClub(ctx context.Context, now time.Time) (store.BMWClubReport, error)
	Car(ctx context.Context) (domain.Car, error)
	CarPassport(ctx context.Context) (domain.CarPassport, error)
	ExpensesForExport(ctx context.Context, month, from, to string, category *domain.Category) ([]domain.Expense, error)
	Issues(ctx context.Context, status string) ([]domain.CarIssue, error)
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	PartsPlan(ctx context.Context) ([]store.PartCandidate, error)
	Readings(ctx context.Context) ([]domain.Reading, error)
	RecentServiceLogs(ctx context.Context, limit int) ([]domain.ServiceLog, error)
	ServiceBook(ctx context.Context) (store.ServiceBook, error)
	ServiceMap(ctx context.Context) (store.ServiceMap, error)
	Symptoms(ctx context.Context) ([]domain.Symptom, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
}

// wrappedCarRepo is the persistence port consumed by annual wrapped handlers.
type wrappedCarRepo interface {
	AnnualWrappedInput(ctx context.Context, year int) (domain.AnnualWrappedInput, error)
	ShareAnnualWrapped(ctx context.Context, year int, payload []byte, includeAmounts bool) (string, error)
}

// sharingCarRepo is the sharing persistence port consumed by dossier and
// transfer handlers.
type sharingCarRepo interface {
	CreateStoLink(ctx context.Context, input store.StoLinkInput) (store.StoLink, error)
	DossierActive(ctx context.Context) (bool, error)
	PreviewDossier(ctx context.Context, today string, showAmounts bool) (store.Dossier, error)
	RevokeDossier(ctx context.Context) error
	RevokeStoLink(ctx context.Context) error
	ShareDossierWithAmounts(ctx context.Context, showAmounts bool) (string, error)
	StoLinkState(ctx context.Context) (store.StoLinkState, error)
}

// integrationsCarRepo is the persistence port consumed by automation, MCP,
// club, watch, market and inbound email handlers.
type integrationsCarRepo interface {
	ApplyMCPCover(ctx context.Context, ticket, hash []byte, path, mime string, size int64, now time.Time) (*string, bool, error)
	BMWClub(ctx context.Context, now time.Time) (store.BMWClubReport, error)
	Benchmarks(ctx context.Context, now time.Time) (store.BenchmarkReport, error)
	CloseWatchEntry(ctx context.Context, tokenID int64, key string, now time.Time) error
	ReviewInboundDraft(ctx context.Context, id int64, options store.InboundDraftConfirmOptions) (store.InboundDraftConfirmation, error)
	UndoInboundDraft(ctx context.Context, id int64, confirmationID string) error
	ConfirmWatchEntry(ctx context.Context, tokenID int64, key string, now time.Time) (store.WatchReceipt, error)
	CreateAutomationFuel(ctx context.Context, e domain.Expense, key string) (domain.Expense, bool, error)
	CreateAutomationReading(ctx context.Context, km int64, date, key string) (domain.Reading, bool, error)
	CaptureHomeAssistantMileage(ctx context.Context, km int64, observedAt time.Time, key string) (domain.Reading, bool, error)
	Currency(ctx context.Context) (string, error)
	DeleteMarketWatch(ctx context.Context) error
	DismissInboundDraft(ctx context.Context, id int64) error
	FinishMCPAttachmentUpload(ctx context.Context, ticketDigest, fileHash []byte, path, contentType string, sizeBytes int64, now time.Time) (bool, error)
	InboundEmailDrafts(ctx context.Context) ([]store.InboundEmailDraft, error)
	JoinBMWClub(ctx context.Context, consent store.BMWClubConsent) error
	JoinBenchmarks(ctx context.Context, consent store.BenchmarkConsent) error
	LeaveBMWClub(ctx context.Context) error
	LeaveBenchmarks(ctx context.Context) error
	MarketWatch(ctx context.Context) (*store.MarketWatch, error)
	PendingWatchEntry(ctx context.Context, tokenID int64, now time.Time) (*store.WatchPending, error)
	Pilot(partners []pilot.Partner) store.PilotStore
	PrepareWatchEntry(ctx context.Context, tokenID int64, key string, payload domain.WatchPayload, now time.Time) (store.WatchPending, error)
	RefreshMarketWatch(ctx context.Context, previous store.MarketWatch, points []market.Point) error
	SaveMarketWatch(ctx context.Context, watch store.MarketWatch) error
	ShareClubIssueMileage(ctx context.Context, input store.BMWClubMileageConsent) error
	WatchCarName(ctx context.Context, tokenID int64, now time.Time) (string, error)
	WithdrawClubIssueMileage(ctx context.Context) error
}

type savedPlacesRepo interface {
	SavedPlaces(context.Context) (domain.SavedPlaces, error)
	SavedPlaceHistory(context.Context) (domain.SavedPlaceHistory, error)
	SaveSavedPlaces(context.Context, []domain.SavedPlace, []domain.SavedPlace, bool) (domain.SavedPlaces, error)
}

// familyCarRepo is the shared budget and driver settlement persistence port.
type familyCarRepo interface {
	FamilyBudget(ctx context.Context) (domain.FamilyBudget, error)
	FamilySettlement(ctx context.Context, from, to string) (domain.FamilySettlement, error)
	SaveFamilyBudget(ctx context.Context, input domain.FamilyBudgetInput) (domain.FamilyBudget, error)
}

// carRepositories is the set of narrow car-scoped ports provided by the store
// for one authorized vehicle.
type carRepositories interface {
	carVehicleRepo
	familyCarRepo
	garageCarRepo
	financeCarRepo
	maintenanceScheduleRepo
	workOrderRepo
	partsWarrantyRepo
	issuesInspectionsRepo
	policiesIncidentsRepo
	tiresRepo
	templatesRemindersRepo
	aiCarRepo
	wrappedCarRepo
	sharingCarRepo
	integrationsCarRepo
	mobileRecordsRepo
	savedPlacesRepo
}
