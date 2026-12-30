package httpapi

import (
	"context"
	"database/sql"
	"time"

	"checkin/server/internal/calendar"
	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
)

// authStore is the auth persistence port consumed by its handlers.
type authStore interface {
	RenewDADGPay(context.Context, domain.UserID)
	AdmitGarageMember(ctx context.Context, telegramID int64, name, code string) (domain.User, error)
	CreateFamilyInvite(ctx context.Context, ownerID domain.UserID, carID domain.CarID, key string) (store.FamilyInvite, store.FamilyStatus, error)
	CreateFamilyInviteRole(ctx context.Context, ownerID domain.UserID, carID domain.CarID, key, role string) (store.FamilyInvite, store.FamilyStatus, error)
	FamilyStatus(ctx context.Context, ownerID domain.UserID) (store.FamilyStatus, error)
	RecordAnalyticsActivity(ctx context.Context, userID domain.UserID, now time.Time) error
	RecordRetentionInteraction(ctx context.Context, userID domain.UserID, carID domain.CarID, event, flow, target string, now time.Time)
	UpdateFamilyMemberRole(ctx context.Context, ownerID, memberID domain.UserID, carID domain.CarID, role string) error
	RemoveFamilyMember(ctx context.Context, ownerID, memberID domain.UserID, carID domain.CarID) error
	RevokeFamilyInvite(ctx context.Context, ownerID domain.UserID, id int64) error
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// garageStore is the garage persistence port consumed by its handlers.
type garageStore interface {
	ArchiveCar(ctx context.Context, userID domain.UserID, carID domain.CarID) error
	Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error)
	CreateCarWithDetails(ctx context.Context, userID domain.UserID, input domain.CarSetup) (domain.CarOption, error)
	DeleteCar(ctx context.Context, userID domain.UserID, carID domain.CarID) ([]string, error)
	GarageOverview(ctx context.Context, userID domain.UserID, q store.GarageOverviewQuery) (domain.GarageOverview, error)
	LatestTelemetry(ctx context.Context, scope domain.CarScope, mileageOnly ...bool) (*domain.StoredTelemetryEvent, error)
	RecordOnboardingEvent(ctx context.Context, userID domain.UserID, input domain.OnboardingEventInput, now time.Time) error
	SetInterfaceTourVersion(ctx context.Context, userID domain.UserID, version string) error
	UnarchiveCar(ctx context.Context, userID domain.UserID, carID domain.CarID) error
}

// financeStore is the finance persistence port consumed by its handlers.
type financeStore interface {
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// maintenanceStore is the maintenance persistence port consumed by its handlers.
type maintenanceStore interface {
	UpdateNotifications(ctx context.Context, userID domain.UserID, patch domain.NotificationSettingsPatch) (domain.NotificationSettings, error)
}

// sharingStore is the sharing persistence port consumed by its handlers.
type sharingStore interface {
	AcceptGuestHistoryTransfer(ctx context.Context, telegramID int64, name, token string) (domain.UserID, domain.CarOption, error)
	AcceptHistoryTransfer(ctx context.Context, buyerID domain.UserID, token string) (domain.CarOption, error)
	AcceptTransferOffer(ctx context.Context, buyerID domain.UserID, token string) (domain.CarOption, error)
	CreateHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID) (string, error)
	CreateTransferOffer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, input store.TransferOfferInput) (store.TransferOfferCreated, error)
	TransferOffers(ctx context.Context, ownerID domain.UserID, carID domain.CarID) ([]store.TransferOffer, error)
	TransferOfferPreview(ctx context.Context, token string) (store.TransferOfferPreview, error)
	RevokeTransferOffer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, offerID int64) error
	Dossier(ctx context.Context, token, today string) (store.Dossier, error)
	HistoryTransferState(ctx context.Context, ownerID domain.UserID, carID domain.CarID) (active, legacy bool, err error)
	PreviewHistoryTransfer(ctx context.Context, token string, buyerID domain.UserID) (store.HistoryTransferPreview, error)
	CreateSelectiveHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, input store.HistorySelectionInput) (string, error)
	HistoryTransferOwnerID(ctx context.Context, token string, buyerID domain.UserID) (domain.UserID, error)
	RevokeHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID) error
	AnnualWrappedByToken(ctx context.Context, token string) (domain.AnnualWrappedReport, error)
	StoDossier(ctx context.Context, token string) (store.StoDossier, error)
	StoMedia(ctx context.Context, token string, symptomID int64) (string, string, error)
}

// integrationsStore is the integrations persistence port consumed by its handlers.
type integrationsStore interface {
	AuthenticateAutomationToken(ctx context.Context, digest []byte, now time.Time) (store.AutomationTokenAuth, error)
	AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error)
	AutomationTokens(ctx context.Context, scope domain.CarScope, now time.Time) ([]store.AutomationToken, error)
	AvailablePartners(ctx context.Context, partners []pilot.Partner) ([]pilot.Partner, error)
	CalendarFeed(ctx context.Context, userID domain.UserID) (store.CalendarFeedState, error)
	CalendarFeedByTokenLanguage(ctx context.Context, rawToken string, now time.Time, language string) (calendar.Feed, error)
	CarScope(ctx context.Context, userID domain.UserID, carID domain.CarID) (domain.CarScope, error)
	ClubPoll(ctx context.Context, userID domain.UserID, vote *string) (store.ClubPoll, error)
	ClubServices(ctx context.Context, userID domain.UserID, directory []store.ClubService, serviceID string, review *store.ServiceReview) ([]store.RatedService, error)
	CreateBankNoticeDraft(ctx context.Context, input store.InboundEmailDraftInput, now time.Time) (store.InboundEmailDraft, bool, error)
	CreateInboundEmailDraft(ctx context.Context, input store.InboundEmailDraftInput, now time.Time) (store.InboundEmailDraft, bool, error)
	InboundEmailAlias(ctx context.Context, scope domain.CarScope) (store.InboundEmailAlias, error)
	InboundEmailAliasByLocalPart(ctx context.Context, localPart string) (store.InboundEmailAliasTarget, error)
	IssueAutomationToken(ctx context.Context, scope domain.CarScope, name string, tokenScope domain.AutomationScope, digest []byte, now time.Time) (store.AutomationToken, error)
	IssueInboundEmailAlias(ctx context.Context, scope domain.CarScope, localPart string, now time.Time) (store.InboundEmailAlias, error)
	IssueMCPToken(ctx context.Context, userID domain.UserID, name string, digest []byte, now time.Time, scopes store.MCPScopes) (store.MCPToken, error)
	MCPAttachmentPreview(ctx context.Context, digest []byte, now time.Time) (store.MCPAttachmentPreviewFile, error)
	MCPAttachmentUploadGrant(ctx context.Context, ticketDigest []byte, now time.Time) (store.MCPAttachmentUploadGrant, error)
	MCPCoverUpload(ctx context.Context, ticket []byte, now time.Time) (store.MCPCoverUpload, error)
	MCPTokens(ctx context.Context, userID domain.UserID, now time.Time) ([]store.MCPToken, error)
	RevokeAutomationToken(ctx context.Context, scope domain.CarScope, id int64) error
	RevokeCalendarFeed(ctx context.Context, userID domain.UserID) error
	RevokeInboundEmailAlias(ctx context.Context, scope domain.CarScope) error
	RevokeAllMCP(ctx context.Context, userID domain.UserID) error
	RevokeMCPToken(ctx context.Context, userID domain.UserID, id int64) error
	UpdateCalendarFeedFilters(ctx context.Context, userID domain.UserID, patch store.CalendarFeedPatch) (store.CalendarFeedState, error)
	UpsertCalendarFeed(ctx context.Context, userID domain.UserID, patch store.CalendarFeedPatch) (store.CalendarFeedCreated, error)
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
}

// webhookStore is the user webhook persistence port consumed by its handlers.
type webhookStore interface {
	CreateWebhook(ctx context.Context, userID domain.UserID, input store.WebhookInput, encryptedSecret string) (domain.Webhook, error)
	Webhooks(ctx context.Context, userID domain.UserID) ([]domain.Webhook, error)
	UpdateWebhook(ctx context.Context, userID domain.UserID, id int64, patch store.WebhookPatch) (domain.Webhook, error)
	DeleteWebhook(ctx context.Context, userID domain.UserID, id int64) error
	WebhookDeliveries(ctx context.Context, userID domain.UserID, webhookID int64) ([]domain.WebhookDelivery, error)
}

// opsStore is the operations persistence port consumed by its handlers.
type opsStore interface {
	AdminInvites(ctx context.Context, offset, limit int) ([]store.AdminInvite, error)
	AdminSummary(ctx context.Context) (store.AdminSummary, error)
	AdminUsers(ctx context.Context, search string, offset, limit int) ([]store.AdminUser, error)
	Database() *sql.DB
	HealthCheck(ctx context.Context) (journalMode string, err error)
	IsWhitelistLocked(telegramID int64) bool
	ListErrorIssues(ctx context.Context, status string, limit int) ([]store.ErrorIssue, error)
	OpenErrorIssueCount(ctx context.Context) (int64, error)
	ProductAnalytics(ctx context.Context, filters store.ProductAnalyticsFilters, now time.Time) (store.ProductAnalyticsResponse, error)
	Ready(ctx context.Context) error
	RecordRetentionInteraction(ctx context.Context, userID domain.UserID, carID domain.CarID, event, flow, target string, now time.Time)
	RecordRetentionNotificationOpened(ctx context.Context, userID domain.UserID, carID domain.CarID, ref string, messageID int64, now time.Time) context.Context
	ReminderQueueMetrics(ctx context.Context) (*store.ReminderQueueMetrics, error)
	RevokeInvite(ctx context.Context, id int64) error
	SetWhitelist(ctx context.Context, id domain.UserID, on bool, note *string) error
	UpdateErrorIssueStatus(ctx context.Context, id int64, status store.ErrorIssueStatus) (store.ErrorIssue, error)
	User(ctx context.Context, userID domain.UserID) (domain.User, error)
	WALBytes() (int64, error)
}

type notificationChannelsStore interface {
	PatchNotificationChannels(context.Context, domain.UserID, domain.NotificationChannelsPatch) error
	SaveWebPushSubscription(context.Context, domain.WebPushSubscription) error
	DeleteWebPushSubscription(context.Context, domain.UserID, int64) error
	UnsubscribeWebPush(context.Context, domain.UserID, string) error
	RenewWebPushSubscription(context.Context, string, domain.WebPushSubscription) error
	SaveNtfyConfig(context.Context, domain.UserID, string, string, *string, *bool) error
	DeleteNotificationEmail(context.Context, domain.UserID) error
}
