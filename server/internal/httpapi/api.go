package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/bmwcover"
	"checkin/server/internal/domain"
	"checkin/server/internal/fines"
	"checkin/server/internal/fxrates"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/intake"
	"checkin/server/internal/market"
	"checkin/server/internal/ops"
	"checkin/server/internal/pilot"
	"checkin/server/internal/receipts"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
	"checkin/server/internal/telemetry"
	"checkin/server/internal/uploads"
	"checkin/server/internal/webhooks"
)

const prefix = "/api/v1"

type Config struct {
	DADGPay  *DADGPay
	Features *ModuleFeatures
	// OpenAIEnv looks up OpenAI settings. It defaults to os.Getenv.
	OpenAIEnv func(string) string
	AI        *ai.Service

	SupportBotURL        string
	CommunityURL         string
	MCPSitesRedirectURL  string
	ClubDirectory        []store.ClubService
	Partners             []pilot.Partner
	WashDay              func() string
	Market               MarketSource
	FineProvider         fines.Provider
	DataDir              string
	Files                uploads.Store
	WebDistDir           string
	PublicURL            string
	ShopLinks            ShopLinksConfig
	BMWCoversDir         string
	AssetsBaseURL        string
	Reminders            *reminders.Service
	ReceiptRecognizer    receipts.Recognizer
	Intake               *intake.Engine
	Invitations          *store.Invitations
	Metrics              *ops.Metrics
	Watchdog             *ops.Watchdog
	ErrorTracker         *ops.ErrorTracker
	Poller               *ops.PollerMonitor
	ProcessHealth        ProcessHealth
	OpsToken             string
	InboundEmailDomain   string
	InboundEmailSecret   string
	InboundEmailNotifier InboundEmailNotifier
	FXSource             fxrates.Source
	// TelemetryCredentialsKey is a base64-encoded 32-byte AES key for connector
	// credentials. When empty, TELEMETRY_CREDENTIALS_KEY is used.
	TelemetryCredentialsKey string
	// TelemetryRegistry overrides provider adapters (tests only).
	TelemetryRegistry *telemetry.Registry
	// FuelCheckout enables the sandbox fuel checkout adapter when non-nil.
	FuelCheckout pilot.FuelCheckoutAdapter
	// WebhookSecretKey is a base64-encoded 32-byte AES key for webhook secrets.
	// When empty, WEBHOOK_SECRET_KEY is used.
	WebhookSecretKey string
}

// API is the composition root: it embeds feature modules and route-level
// middleware so the HTTP mux can address handlers as a single value.
type API struct {
	billingStore billingStore
	dadgPay      *DADGPay
	*accessGate
	*opsAPI
	*sharingAPI
	*aiAPI
	*financeAPI
	*maintenanceAPI
	*integrationsAPI
	*garageAPI
	*handoffAPI
	*fleetAPI
	*authAPI
	fx        *fxAPI
	telemetry *telemetryService
	webhooks  *webhooksAPI
}

type route struct {
	method  string
	handler http.HandlerFunc
}

func register(mux *http.ServeMux, path string, routes ...route) {
	methods := make([]string, 0, len(routes)+1)
	for _, r := range routes {
		mux.HandleFunc(r.method+" "+path, r.handler)
		methods = append(methods, r.method)
		if r.method == http.MethodGet {
			methods = append(methods, http.MethodHead)
		}
	}
	mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Allow", strings.Join(methods, ", "))
		sendError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Метод запроса не поддерживается.", "")
	})
}

func New(db *store.Store, authService *auth.Service, config Config) http.Handler {
	if config.Files == nil {
		config.Files = uploads.WrapEncrypted(uploads.NewLocal(filepath.Join(config.DataDir, "uploads")), nil)
	}
	if config.OpenAIEnv == nil {
		config.OpenAIEnv = os.Getenv
	}
	if config.AI == nil {
		config.AI = ai.NewFromEnv(config.OpenAIEnv, db, db)
	}
	if config.Market == nil {
		config.Market = market.NewClient()
	}
	if config.FXSource == nil {
		config.FXSource = fxrates.NewClient()
	}
	coversDir := strings.TrimSpace(config.BMWCoversDir)
	if coversDir == "" {
		coversDir = filepath.Join(config.DataDir, "bmw-covers")
	}
	features := ModuleFeatures{BMW: true, Club: true, Pilot: len(config.Partners) > 0}
	if config.Features != nil {
		features = *config.Features
		if !features.Pilot {
			config.Partners = nil
			config.WashDay = nil
		}
	}
	manifest := bmwcover.Load(coversDir)
	db.SetCovers(manifest)
	metrics := config.Metrics
	if metrics == nil {
		metrics = ops.NewMetrics(nil)
	}
	errorTracker := config.ErrorTracker
	if errorTracker == nil {
		errorTracker = ops.NewErrorTracker(db, nil, metrics, nil)
	}
	recognitionSlots := make(chan struct{}, maxDocumentRecognitions)
	mediaService := newMedia(config.Files)
	fileInputService := &fileInput{media: mediaService}
	aiAccessService := &aiAccess{ai: config.AI, auth: authService, store: db, recognitionSlots: recognitionSlots}
	accessGateService := &accessGate{
		auth:  authService,
		store: db,
		forCar: func(scope domain.CarScope) carRepositories {
			return db.ForCar(scope)
		},
	}
	presenter := carPresenter{partners: config.Partners, assetsBase: config.AssetsBaseURL}
	fineProvider := config.FineProvider
	if fineProvider == nil {
		fineProvider = fines.Default()
	}
	telemetryKey := strings.TrimSpace(config.TelemetryCredentialsKey)
	if telemetryKey == "" {
		telemetryKey = strings.TrimSpace(os.Getenv("TELEMETRY_CREDENTIALS_KEY"))
	}
	telemetryRegistry := config.TelemetryRegistry
	if telemetryRegistry == nil {
		telemetryRegistry = telemetry.DefaultRegistry()
	}
	webhookKey := strings.TrimSpace(config.WebhookSecretKey)
	if webhookKey == "" {
		webhookKey = strings.TrimSpace(os.Getenv("WEBHOOK_SECRET_KEY"))
	}
	webhookCipher, _ := webhooks.ParseKey(webhookKey)
	a := &API{
		billingStore: db,
		dadgPay:      config.DADGPay,
		accessGate:   accessGateService,
		aiAPI: &aiAPI{
			aiAccess:   aiAccessService,
			intake:     config.Intake,
			voiceSlots: make(chan struct{}, maxVoiceConcurrency),
		},
		sharingAPI: &sharingAPI{store: db, auth: authService, fileInput: fileInputService},
		financeAPI: &financeAPI{
			aiAccess:  aiAccessService,
			fileInput: fileInputService,
			store:     db,
			receipts:  config.ReceiptRecognizer,
			metrics:   metrics,
		},
		maintenanceAPI: &maintenanceAPI{
			carPresenter:     presenter,
			fileInput:        fileInputService,
			aiAccess:         aiAccessService,
			store:            db,
			reminders:        config.Reminders,
			fineProvider:     fineProvider,
			forFines:         func(scope domain.CarScope) finesTaxStore { return db.ForCar(scope) },
			forPartsCompare:  func(scope domain.CarScope) partsCompareStore { return db.ForCar(scope) },
			forTemplateApply: func(scope domain.CarScope) maintenanceTemplateApplyStore { return db.ForCar(scope) },
			forTireTracking:  func(scope domain.CarScope) tireTrackingStore { return db.ForCar(scope) },
		},
		handoffAPI: &handoffAPI{
			forCar: func(scope domain.CarScope) handoffRepo { return db.ForCar(scope) },
		},
		garageAPI: &garageAPI{
			carPresenter:           presenter,
			fileInput:              fileInputService,
			aiAccess:               aiAccessService,
			accessGate:             accessGateService,
			store:                  db,
			auth:                   authService,
			coversDir:              coversDir,
			manifest:               manifest,
			forSymptomMedia:        func(scope domain.CarScope) symptomMediaStore { return db.ForCar(scope) },
			forValuationsFinancing: func(scope domain.CarScope) valuationsFinancingRepo { return db.ForCar(scope) },
		},
		fleetAPI: &fleetAPI{
			store: db,
			auth:  authService,
		},
		integrationsAPI: &integrationsAPI{
			accessGate:                accessGateService,
			fileInput:                 fileInputService,
			store:                     db,
			auth:                      authService,
			features:                  features,
			directory:                 config.ClubDirectory,
			partners:                  config.Partners,
			fuelCheckout:              config.FuelCheckout,
			washDay:                   config.WashDay,
			market:                    config.Market,
			inboundEmailDomain:        strings.ToLower(strings.TrimPrefix(strings.TrimSpace(config.InboundEmailDomain), "@")),
			inboundEmailWebhookSecret: strings.TrimSpace(config.InboundEmailSecret),
			inboundEmailNotifier:      config.InboundEmailNotifier,
		},
		opsAPI: &opsAPI{
			store: db, auth: authService, reminders: config.Reminders,
			metrics: metrics, watchdog: config.Watchdog, errorTracker: errorTracker,
			poller: config.Poller, processHealth: config.ProcessHealth, receipts: config.ReceiptRecognizer,
			opsToken: strings.TrimSpace(config.OpsToken),
		},
		authAPI: &authAPI{
			accessGate:     accessGateService,
			store:          db,
			ai:             config.AI,
			features:       features,
			shopLinks:      config.ShopLinks,
			invitations:    config.Invitations,
			billingEnabled: config.DADGPay != nil,
		},
		fx: &fxAPI{rates: fxrates.NewService(fxCache{store: db}, config.FXSource)},
		telemetry: newTelemetryService(
			telemetryKey, telemetryRegistry,
			func(scope domain.CarScope) telemetryConnectorStore { return db.ForCar(scope) },
			func(scope domain.CarScope) telemetryDraftStore { return db.ForCar(scope) },
		),
		webhooks: &webhooksAPI{store: db, auth: authService, cipher: webhookCipher},
	}
	mux := http.NewServeMux()
	register(mux, prefix+"/health", route{"GET", health})
	register(mux, prefix+"/ready", route{"GET", a.ready})
	issuer := mcpIssuer(config.PublicURL)
	var sitesRedirect string
	sitesCallback := publicHTTPSURL(config.MCPSitesRedirectURL)
	if sitesCallback != nil && sitesCallback.RawQuery != "" {
		sitesCallback = nil
	}
	if sitesCallback != nil {
		sitesRedirect = sitesCallback.String()
	}
	register(mux, prefix+"/info", route{"GET", appInfo(config, sitesCallback)})
	register(mux, prefix+"/expenses/csv/example", route{"GET", expensesCSVExample})
	register(mux, prefix+"/club/poll", route{"GET", moduleRoute(features.Club, a.clubPoll)}, route{"POST", moduleRoute(features.Club, a.clubPoll)})
	register(mux, prefix+"/club/services", route{"GET", moduleRoute(features.Club, a.clubServices)})
	register(mux, prefix+"/club/services/{serviceId}/review", route{"PUT", moduleRoute(features.Club, a.clubServices)}, route{"DELETE", moduleRoute(features.Club, a.clubServices)})
	register(mux, prefix+"/settings/notifications", route{"PATCH", a.updateNotifications})
	register(mux, prefix+"/calendar/feed", route{"GET", a.calendarFeed}, route{"POST", a.createCalendarFeed}, route{"PATCH", a.updateCalendarFeed}, route{"DELETE", a.revokeCalendarFeed})
	register(mux, prefix+"/settings/mcp-tokens", route{"GET", a.mcpTokens}, route{"POST", a.issueMCPToken})
	register(mux, prefix+"/settings/mcp-tokens/{id}", route{"DELETE", a.revokeMCPToken})
	register(mux, prefix+"/webhooks", route{"GET", a.webhooks.list}, route{"POST", a.webhooks.create})
	register(mux, prefix+"/webhooks/{id}", route{"PATCH", a.webhooks.update}, route{"DELETE", a.webhooks.remove})
	register(mux, prefix+"/webhooks/{id}/deliveries", route{"GET", a.webhooks.deliveries})
	oauth := mcpOAuth{authAPI: a.authAPI, store: db, issuer: issuer, sitesRedirect: sitesRedirect}
	oauthPublic := oauth.publicEndpoints()
	register(mux, prefix+"/auth/mcp/authorize", route{"GET", oauth.authorize}, route{"POST", oauth.authorize})
	mcpHandler := garagemcp.NewHTTPHandler(db, oauth.issuer, func(ctx context.Context, userID domain.UserID) error {
		return a.ensureWritable(ctx, userID)
	})
	register(mux, prefix+"/auth/session", route{"GET", a.session})
	register(mux, prefix+"/me", route{"GET", a.session})
	register(mux, prefix+"/billing", route{"GET", a.billing}, route{"POST", a.billing})
	register(mux, prefix+"/access/subscribe", route{"GET", a.subscribe})
	register(mux, prefix+"/access/recheck", route{"POST", a.refreshAccess})
	register(mux, prefix+"/auth/telegram/login", route{"GET", a.telegramLogin})
	register(mux, prefix+"/auth/telegram/callback", route{"GET", a.telegramCallback})
	register(mux, prefix+"/auth/telegram/miniapp", route{"POST", a.telegramMiniApp})
	register(mux, prefix+"/auth/dadg/login", route{"GET", a.dadgLogin})
	register(mux, prefix+"/auth/dadg/link", route{"POST", a.dadgLink})
	register(mux, prefix+"/auth/dadg/link-handoff", route{"GET", a.dadgLinkHandoff})
	register(mux, prefix+"/auth/dadg/callback", route{"GET", a.dadgCallback})
	register(mux, prefix+"/auth/local-login", route{"POST", a.localLogin})
	register(mux, prefix+"/auth/dev-login", route{"POST", a.devLogin})
	register(mux, prefix+"/auth/logout", route{"POST", a.logout})
	register(mux, prefix+"/auth/logout-all", route{"POST", a.logoutAll})
	register(mux, prefix+"/auth/access/refresh", route{"POST", a.refreshAccess})
	invites := inviteRoutes{authService, config.Invitations}
	register(mux, prefix+"/invites", route{"GET", invites.status}, route{"POST", invites.create})
	register(mux, prefix+"/family", route{"GET", a.familyStatus})
	register(mux, prefix+"/family/invites/{id}", route{"DELETE", a.revokeFamilyInvite})
	register(mux, prefix+"/family/redeem", route{"POST", a.redeemFamilyInvite})
	register(mux, prefix+"/fx/rate", route{"GET", a.fx.rate})
	mux.Handle(prefix+"/admin/", a.adminHandler())
	register(mux, prefix+"/cars", route{"GET", a.cars}, route{"POST", a.createCar})
	register(mux, prefix+"/maintenance-templates", route{"GET", a.maintenanceTemplates})
	register(mux, prefix+"/vin/decode", route{"GET", a.vinDecode})
	register(mux, prefix+"/garage/overview", route{"GET", a.garageOverview})
	register(mux, prefix+"/fleet/overview", route{"GET", a.fleetOverview})
	register(mux, prefix+"/fleet/profile", route{"GET", a.getFleetProfile}, route{"PUT", a.saveFleetProfile})
	register(mux, prefix+"/fleet/export.csv", route{"GET", a.exportFleetCSV})
	register(mux, prefix+"/onboarding/events", route{"POST", a.recordOnboardingEvent})
	register(mux, prefix+"/onboarding/tour", route{"PUT", a.saveInterfaceTour})
	register(mux, prefix+"/bmw-covers", route{"GET", moduleRoute(features.BMW, a.bmwCovers)})
	registerCar := func(path string, routes ...route) {
		for i, r := range routes {
			routes[i].handler = a.withCarScope(r.handler)
		}
		pattern := prefix + "/cars/{carId}" + path
		switch path {
		case "/bank-imports/{id}", "/parts-plan/{id}", "/symptoms/{id}", "/trips/{id}":
			// Resolve the path before the method so literal draft endpoints take
			// precedence over a journal record ID for every method.
			methods := http.NewServeMux()
			register(methods, pattern, routes...)
			mux.Handle(pattern, methods)
		case "/parts/quotes", "/parts/cross-refs", "/parts/compare", "/maintenance/apply-template":
			// Literal paths overlap the {id} wildcard above. Register only their
			// methods so Go 1.22 ServeMux does not see a method/path ambiguity.
			for _, r := range routes {
				mux.HandleFunc(r.method+" "+pattern, r.handler)
			}
		default:
			register(mux, pattern, routes...)
		}
	}
	a.registerParts(registerCar)
	a.registerMultibrandParts(registerCar)
	registerCar("/parts-plan/compare-ai", route{"POST", a.comparePartsAI})
	registerCar("/analytics/repair-vs-sell-ai", route{"POST", a.repairVsSellAI})
	registerCar("/retrofit-projects", route{"GET", a.retrofitProjects}, route{"POST", a.createRetrofitProject})
	registerCar("/retrofit-projects/{id}", route{"PUT", a.updateRetrofitProject}, route{"DELETE", a.deleteRetrofitProject})
	a.registerAssistant(registerCar)
	a.registerVisionAI(registerCar)
	a.registerVoice(registerCar)
	a.registerMobileRecords(registerCar)
	a.registerClub(mux)
	registerCar("/estimates/recognize", route{"POST", a.recognizeEstimate})
	registerCar("/estimates", route{"GET", a.estimates}, route{"POST", a.saveEstimate})
	registerCar("/work-orders", route{"POST", a.commitWorkOrder})
	registerCar("/work-orders/{id}", route{"GET", a.workOrder})
	registerCar("", route{"GET", a.car}, route{"PATCH", a.updateCar}, route{"DELETE", a.deleteCar})
	registerCar("/family/invites", route{"POST", a.createFamilyInvite})
	registerCar("/family/members/{userId}", route{"DELETE", a.removeFamilyMember}, route{"PATCH", a.updateFamilyMemberRole})
	registerCar("/family/budget", route{"GET", a.familyBudget}, route{"PUT", a.saveFamilyBudget})
	registerCar("/family/settlement", route{"GET", a.familySettlement})
	registerCar("/onboarding", route{"PUT", a.onboarding})
	registerCar("/passport", route{"GET", a.carPassport}, route{"PUT", a.updateCarPassport})
	registerCar("/passport/ownership", route{"PUT", a.updateOwnership})
	registerCar("/cheat-sheet", route{"GET", a.carCheatSheet}, route{"PUT", a.updateCarCheatSheet})
	registerCar("/recall-checks", route{"GET", a.recallChecks})
	registerCar("/recall-checks/{campaignId}", route{"PUT", a.saveRecallCheck}, route{"DELETE", a.deleteRecallCheck})
	registerCar("/insurance-policies", route{"GET", a.insurancePolicies}, route{"POST", a.createInsurancePolicy})
	registerCar("/insurance-policies/{id}", route{"PUT", a.updateInsurancePolicy})
	registerCar("/benchmarks", route{"GET", a.benchmarkReport}, route{"PUT", a.joinBenchmarks}, route{"DELETE", a.leaveBenchmarks})
	registerCar("/incidents", route{"GET", a.incidentCases}, route{"POST", a.createIncidentCase})
	registerCar("/incidents/{id}", route{"GET", a.incidentCase}, route{"PUT", a.updateIncidentCase}, route{"DELETE", a.deleteIncidentCase})
	registerCar("/incidents/{id}/export", route{"GET", a.exportIncidentCase})
	registerCar("/incidents/{id}/files", route{"GET", a.incidentCaseFiles}, route{"POST", a.uploadIncidentCaseFile})
	registerCar("/incidents/{id}/files/{fileId}", route{"GET", a.incidentCaseFile}, route{"DELETE", a.deleteIncidentCaseFile})
	registerCar("/market/models", route{"GET", a.marketModels})
	registerCar("/market", route{"GET", a.marketWatch}, route{"PUT", a.saveMarketWatch}, route{"DELETE", a.deleteMarketWatch})
	registerCar("/archive", route{"POST", a.archiveCar})
	registerCar("/unarchive", route{"POST", a.unarchiveCar})
	registerCar("/photo", route{"GET", a.photo}, route{"POST", a.uploadPhoto}, route{"DELETE", a.deletePhoto})
	a.registerStudioCover(registerCar)
	registerCar("/history", route{"GET", a.carHistory})
	register(mux, prefix+"/telemetry/ingest", route{"POST", a.ingestTelemetry})
	registerCar("/telemetry", route{"POST", a.ingestCarTelemetry})
	registerCar("/telemetry/latest", route{"GET", a.latestTelemetry})
	registerCar("/dtc-drafts", route{"GET", a.listDTCDrafts})
	registerCar("/dtc-drafts/{id}/promote", route{"POST", a.promoteDTCDraft})
	registerCar("/dtc-drafts/{id}/dismiss", route{"POST", a.dismissDTCDraft})
	registerCar("/telemetry-connectors", route{"GET", a.listTelemetryConnectors}, route{"POST", a.createTelemetryConnector})
	registerCar("/telemetry-connectors/{id}", route{"DELETE", a.deleteTelemetryConnector})
	registerCar("/telemetry-connectors/{id}/sync", route{"POST", a.syncTelemetryConnector})
	registerCar("/odometer", route{"GET", a.readings}, route{"POST", a.createReading})
	registerCar("/trips", route{"GET", a.trips}, route{"POST", a.startTrip})
	registerCar("/trips/auto-start", route{"POST", a.autoStartTrip})
	registerCar("/trips/auto-finish", route{"POST", a.autoFinishTrip})
	registerCar("/trips/report", route{"GET", a.tripReport})
	registerCar("/trips/{id}/expenses", route{"GET", a.tripExpenses})
	registerCar("/trips/{id}/split", route{"GET", a.tripSplit}, route{"PUT", a.tripSplit})
	registerCar("/trips/{id}/finish", route{"POST", a.finishTrip})
	registerCar("/trips/{id}", route{"PATCH", a.updateTrip})
	registerCar("/ev-summary", route{"GET", a.evSummary})
	registerCar("/tires", route{"GET", a.tires})
	registerCar("/tires/sets/{season}", route{"PUT", a.updateTireSet})
	registerCar("/tires/changeovers", route{"POST", a.saveTireChangeover})
	registerCar("/tires/changeovers/{id}", route{"PUT", a.saveTireChangeover})
	registerCar("/tires/tread-logs", route{"GET", a.tiresTreadLogs}, route{"POST", a.createTireTreadLog})
	registerCar("/tires/tread-logs/{id}", route{"DELETE", a.deleteTireTreadLog})
	registerCar("/tires/rotate", route{"POST", a.rotateTires})
	registerCar("/fines", route{"GET", a.fines}, route{"POST", a.createFine})
	registerCar("/fines-import", route{"POST", a.syncFines})
	registerCar("/fines/{fineId}", route{"PATCH", a.updateFine}, route{"DELETE", a.deleteFine})
	registerCar("/fines/{fineId}/pay", route{"POST", a.payFine})
	registerCar("/tax-profile", route{"GET", a.getTaxProfile}, route{"PUT", a.saveTaxProfile})
	registerCar("/pilot", route{"GET", moduleRoute(config.Features == nil || features.Pilot, a.pilotBoard)}, route{"POST", moduleRoute(config.Features == nil || features.Pilot, a.createPilot)})
	registerCar("/pilot/{id}/{action}", route{"POST", moduleRoute(config.Features == nil || features.Pilot, a.pilotAction)})
	registerCar("/fuel-checkout/init", route{"POST", a.fuelCheckoutGuard(a.fuelCheckoutInit)})
	registerCar("/fuel-checkout/orders", route{"GET", a.fuelCheckoutGuard(a.fuelCheckoutOrders)})
	registerCar("/fuel-checkout/orders/{id}/reconcile", route{"POST", a.fuelCheckoutGuard(a.fuelCheckoutReconcile)})
	registerCar("/supplies", route{"GET", a.supplies}, route{"POST", a.createSupply})
	registerCar("/expenses", route{"GET", a.expenses}, route{"POST", a.createExpense})
	registerCar("/expenses/export/all", route{"GET", a.exportExpenses})
	registerCar("/receipts/recognize", route{"POST", a.recognizeReceipt})
	registerCar("/receipts/recognize-ai", route{"POST", a.recognizeReceiptAI})
	registerCar("/estimates/audit", route{"POST", a.auditEstimate})
	registerCar("/handoffs", route{"GET", a.handoffs}, route{"POST", a.createHandoff})
	registerCar("/handoffs/{id}/estimate", route{"POST", a.submitHandoffEstimate})
	registerCar("/handoffs/{id}/approve", route{"POST", a.approveHandoff})
	registerCar("/handoffs/{id}/invoice", route{"POST", a.submitHandoffInvoice})
	registerCar("/handoffs/{id}/confirm", route{"POST", a.confirmHandoff})
	registerCar("/handoffs/{id}/revoke", route{"POST", a.revokeHandoff})
	registerCar("/receipts/parse-qr", route{"POST", a.parseReceiptQR})
	registerCar("/receipts/expenses", route{"POST", a.createReceiptExpenses})
	registerCar("/bank-imports/categorize-ai", route{"POST", a.categorizeBankAI})
	registerCar("/bank-imports", route{"GET", a.bankHistory}, route{"POST", a.importBank})
	registerCar("/bank-imports/{id}", route{"DELETE", a.undoBankImport})
	registerCar("/expenses/csv/export", route{"GET", a.exportExpensesCSV})
	registerCar("/expenses/csv/import", route{"POST", a.importExpensesCSV})
	registerCar("/expenses/csv/preview", route{"POST", a.previewExpensesCSV})
	registerCar("/expenses/csv/confirm", route{"POST", a.confirmExpensesCSV})
	registerCar("/expenses/{id}", route{"GET", a.expense}, route{"PATCH", a.updateExpense}, route{"DELETE", a.deleteExpense})
	registerCar("/summary", route{"GET", a.summary})
	registerCar("/monthly-report", route{"GET", a.monthlyReport})
	registerCar("/wrapped/{year}", route{"GET", a.annualWrapped})
	registerCar("/wrapped/{year}/share", route{"POST", a.shareAnnualWrapped})
	registerCar("/recommendations", route{"GET", a.recommendations})
	registerCar("/recommendations/action", route{"POST", a.actRecommendation})
	registerCar("/search", route{"GET", a.search})
	registerCar("/analytics/compare", route{"GET", a.compareAnalytics})
	registerCar("/analytics/monthly", route{"GET", a.monthlyAnalytics})
	registerCar("/analytics/fuel", route{"GET", a.fuelHistory})
	registerCar("/analytics/events", route{"POST", a.retentionEvent})
	registerCar("/workshops", route{"GET", a.workshops}, route{"POST", a.createWorkshop})
	registerCar("/workshops/{id}", route{"PATCH", a.updateWorkshop}, route{"DELETE", a.deleteWorkshop})
	registerCar("/warranties", route{"GET", a.warranties})
	registerCar("/warranties/{id}", route{"PUT", a.saveWarranty}, route{"DELETE", a.deleteWarranty})
	registerCar("/valuations", route{"GET", a.valuations}, route{"POST", a.createValuation})
	registerCar("/valuations/{id}", route{"DELETE", a.deleteValuation})
	registerCar("/financing", route{"GET", a.financing}, route{"PUT", a.saveFinancing}, route{"DELETE", a.deleteFinancing})
	registerCar("/financing/simulate", route{"POST", a.simulateFinancing})
	registerCar("/attachments", route{"GET", a.listAttachments}, route{"POST", a.uploadAttachment})
	registerCar("/attachments/{id}", route{"DELETE", a.deleteAttachment})
	registerCar("/attachments/{id}/file", route{"GET", a.attachmentFile})
	registerCar("/maintenance", route{"GET", a.maintenance}, route{"POST", a.createMaintenance})
	registerCar("/maintenance/{id}", route{"PATCH", a.updateMaintenance}, route{"DELETE", a.deleteMaintenance})
	registerCar("/maintenance/{id}/complete", route{"POST", a.completeMaintenance})
	registerCar("/maintenance/{id}/postpone", route{"POST", a.postponeMaintenance})
	registerCar("/issues", route{"GET", a.issues}, route{"POST", a.createIssue})
	registerCar("/issues/{id}", route{"PATCH", a.updateIssue}, route{"DELETE", a.deleteIssue})
	registerCar("/issues/{id}/resolve", route{"POST", a.resolveIssue})
	registerCar("/inspection-templates", route{"GET", a.inspectionTemplates}, route{"POST", a.createInspectionTemplate})
	registerCar("/inspection-templates/{id}", route{"PUT", a.updateInspectionTemplate}, route{"DELETE", a.deleteInspectionTemplate})
	registerCar("/inspections", route{"GET", a.inspections}, route{"POST", a.createInspection})
	registerCar("/saved-places", route{"GET", a.savedPlaces}, route{"PUT", a.saveSavedPlaces})
	registerCar("/saved-places/history", route{"GET", a.savedPlaceHistory})
	registerCar("/parking", route{"GET", a.parking}, route{"POST", a.startParking})
	registerCar("/parking/{id}", route{"PATCH", a.updateParking})
	registerCar("/parking/{id}/photo", route{"GET", a.parkingPhoto}, route{"POST", a.setParkingPhoto})
	registerCar("/parking/{id}/expense", route{"POST", a.recordParkingExpense})
	registerCar("/parking/{id}/finish", route{"POST", a.finishParking})
	registerCar("/symptoms/draft-ai", route{"POST", a.draftSymptomAI})
	registerCar("/symptoms/workshop-brief-ai", route{"POST", a.workshopBriefAI})
	registerCar("/symptoms/mechanic-brief", route{"GET", a.mechanicBrief})
	registerCar("/symptoms", route{"GET", a.symptoms}, route{"POST", a.createSymptom})
	registerCar("/symptoms/{id}", route{"DELETE", a.deleteSymptom}, route{"PATCH", a.updateSymptom})
	registerCar("/symptoms/{id}/file", route{"GET", a.symptomFile})
	registerCar("/symptoms/{id}/attachments", route{"GET", a.symptomAttachments}, route{"POST", a.uploadSymptomAttachment})
	registerCar("/symptoms/{id}/attachments/{attachmentId}", route{"DELETE", a.deleteSymptomAttachment})
	registerCar("/symptoms/{id}/attachments/{attachmentId}/file", route{"GET", a.symptomAttachmentFile})
	registerCar("/symptom-report", route{"GET", a.symptomReport})
	registerCar("/service-logs", route{"GET", a.serviceLogs}, route{"POST", a.createServiceLog})
	registerCar("/service-logs/{id}", route{"DELETE", a.deleteServiceLog})
	registerCar("/service-book/sale-listing-ai", route{"POST", a.saleListingAI})
	registerCar("/service-book", route{"GET", a.serviceBook})
	registerCar("/service-book/links", route{"GET", a.bookLinks})
	registerCar("/service-book/share-preview", route{"GET", a.previewDossier(config.PublicURL)})
	registerCar("/service-book/share", route{"POST", a.shareDossier}, route{"DELETE", a.revokeDossier})
	registerCar("/service-book/transfer", route{"POST", a.createHistoryTransfer}, route{"DELETE", a.revokeHistoryTransfer})
	registerCar("/transfer-offers", route{"POST", a.createTransferOffer}, route{"GET", a.listTransferOffers})
	registerCar("/transfer-offers/{offerId}", route{"DELETE", a.revokeTransferOffer})
	registerCar("/sto-link", route{"GET", a.stoLinkState}, route{"POST", a.createStoLink}, route{"DELETE", a.revokeStoLink})
	register(mux, prefix+"/history-transfers/accept", route{"POST", a.acceptHistoryTransfer})
	register(mux, prefix+"/transfer-offers/accept", route{"POST", a.acceptTransferOffer})
	registerCar("/service-map", route{"GET", a.serviceMap})
	registerCar("/service-map/{target}/{id}", route{"PUT", a.setServiceZones})
	registerCar("/reminders", route{"GET", a.reminderStatus})
	registerCar("/reminders/check", route{"POST", a.checkReminders})
	registerCar("/templates", route{"GET", a.templates}, route{"POST", a.createTemplate})
	registerCar("/templates/{id}", route{"PATCH", a.updateTemplate}, route{"DELETE", a.deleteTemplate})
	registerCar("/templates/{id}/confirm", route{"POST", a.confirmRecurringTemplate})
	registerCar("/templates/{id}/skip", route{"POST", a.skipRecurringTemplate})
	registerCar("/automation-tokens", route{"GET", a.automationTokens}, route{"POST", a.issueAutomationToken})
	registerCar("/automation-tokens/{id}", route{"DELETE", a.revokeAutomationToken})
	registerCar("/inbound-email", route{"GET", a.inboundEmailStatus}, route{"POST", a.issueInboundEmailAddress}, route{"DELETE", a.revokeInboundEmailAddress})
	registerCar("/inbound-email/drafts/{id}/confirm", route{"POST", a.confirmInboundEmailDraft})
	registerCar("/inbound-email/confirm-drafts", route{"POST", a.confirmInboundEmailDraftBatch})
	registerCar("/inbound-email/drafts/{id}/undo", route{"POST", a.undoInboundEmailDraft})
	registerCar("/inbound-email/drafts/{id}", route{"DELETE", a.dismissInboundEmailDraft})
	hooksMux := http.NewServeMux()
	register(hooksMux, prefix+"/hooks/fuel", route{"POST", a.withAutomationScope(domain.AutomationFuel, a.hookFuel)})
	register(hooksMux, prefix+"/hooks/odometer", route{"POST", a.withAutomationScope(domain.AutomationOdometer, a.hookOdometer)})
	register(hooksMux, prefix+"/hooks/watch/parse", route{"POST", a.withAutomationScope(domain.AutomationWatch, a.hookWatchParse)})
	register(hooksMux, prefix+"/hooks/watch/pending", route{"GET", a.withAutomationScope(domain.AutomationWatch, a.hookWatchPending)})
	register(hooksMux, prefix+"/hooks/watch/prepare", route{"POST", a.withAutomationScope(domain.AutomationWatch, a.hookWatchPrepare)})
	register(hooksMux, prefix+"/hooks/watch/confirm", route{"POST", a.withAutomationScope(domain.AutomationWatch, a.hookWatchConfirm)})
	register(hooksMux, prefix+"/hooks/watch/close", route{"POST", a.withAutomationScope(domain.AutomationWatch, a.hookWatchClose)})
	register(hooksMux, prefix+"/hooks/inbound-email", route{"POST", a.hookInboundEmail})
	register(hooksMux, prefix+"/hooks/bank-notice", route{"POST", a.withAutomationScope(domain.AutomationNotice, a.hookBankNotice)})
	register(hooksMux, prefix+"/hooks/widget-summary", route{"GET", a.withAutomationScope(domain.AutomationWidget, a.hookWidgetSummary)})
	hooksHandler := protectAutomationHook(hooksMux)
	opsMux := http.NewServeMux()
	register(opsMux, prefix+"/health/deep", route{"GET", a.deepHealth})
	register(opsMux, prefix+"/metrics", route{"GET", a.metricsHandler})
	opsHandler := a.protectOps(opsMux)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
	})

	authService.Sessions.ErrorFunc = internalError
	protection := http.NewCrossOriginProtection()
	protection.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sendError(w, http.StatusForbidden, "forbidden_origin", "Запрос с этого источника запрещён.", "")
	}))
	protected := protection.Handler(mux)
	public := http.NewServeMux()
	dossier := a.publicDossier(config.PublicURL)
	public.HandleFunc("GET /v/{$}", dossierEntry)
	register(public, prefix+"/dossier", route{"GET", dossier})
	public.HandleFunc("GET /sto/{$}", stoEntry)
	public.HandleFunc("GET /cal/{file}", a.publicCalendarFeed)
	register(public, prefix+"/sto-share", route{"GET", a.publicStoLink(config.PublicURL)})
	register(public, prefix+"/wrapped/{token}", route{"GET", a.publicAnnualWrapped})
	register(public, prefix+"/sto-share/media/{symptomId}", route{"GET", a.publicStoMedia})
	register(public, prefix+"/history-transfers/preview", route{"POST", authService.Sessions.LoadAndSave(http.HandlerFunc(a.previewHistoryTransfer)).ServeHTTP})
	register(public, prefix+"/transfer-offers/preview", route{"POST", a.publicTransferOfferPreview})
	register(public, prefix+"/mcp/cover", route{"POST", a.uploadMCPCover})
	register(public, prefix+"/mcp/attachments", route{"POST", a.uploadMCPAttachment})
	register(public, prefix+"/mcp/attachments/preview/{token}", route{"GET", a.previewMCPAttachment})
	register(public, prefix+"/client-errors", route{"POST", a.reportClientError})
	publicHandler := protection.Handler(public)
	withSession := authService.Sessions.LoadAndSave(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := authService.CheckSession(r.Context()); err != nil {
			internalError(w, r, err)
			return
		}
		source := "web"
		if authService.IsMiniAppSession(r.Context()) {
			source = "miniapp"
		}
		r = r.WithContext(store.WithAnalyticsSource(r.Context(), source))
		if !strings.HasPrefix(r.URL.Path, prefix+"/auth/") && authService.UserID(r.Context()) == 0 {
			telegramID, _ := authService.PendingTransfer(r.Context())
			if telegramID == 0 || r.Method != http.MethodPost || r.URL.Path != prefix+"/history-transfers/accept" {
				sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите, чтобы открыть гараж.", "")
				return
			}
		}
		if !a.allowRequest(w, r) {
			return
		}
		protected.ServeHTTP(w, r)
	}))

	webPolicy := frontendPolicy(config.AssetsBaseURL)
	if authService.LocalEnabled() {
		// Keep third-party scripts off the local credential screen.
		webPolicy = strings.Replace(webPolicy, " https://telegram.org;", ";", 1)
	}
	return a.withObservability(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		publicSto := strings.HasPrefix(r.URL.Path, "/sto/") || r.URL.Path == prefix+"/sto-share" || strings.HasPrefix(r.URL.Path, prefix+"/sto-share/media/")
		publicCalendar := strings.HasPrefix(r.URL.Path, "/cal/")
		publicTransferOffer := r.URL.Path == prefix+"/transfer-offers/preview"
		publicWrapped := strings.HasPrefix(r.URL.Path, prefix+"/wrapped/")
		if strings.HasPrefix(r.URL.Path, "/v/") || r.URL.Path == prefix+"/dossier" || publicSto || publicCalendar || publicWrapped || r.URL.Path == prefix+"/history-transfers/preview" || publicTransferOffer {
			w.Header().Set("Cache-Control", "private, no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
			publicHandler.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/assets/bmw-covers/") {
			a.serveCover(w, r)
			return
		}
		oauthEndpoint := strings.HasPrefix(r.URL.Path, "/.well-known/oauth-") || strings.HasPrefix(r.URL.Path, prefix+"/oauth/")
		if (oauthEndpoint || r.URL.Path == authorizePath) && !garagemcp.SecureTransport(r) {
			http.Error(w, "OAuth requires HTTPS or a loopback proxy", http.StatusForbidden)
			return
		}
		if oauthEndpoint {
			if oauth.issuer == "" {
				http.NotFound(w, r)
				return
			}
			oauthPublic.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
			if r.URL.Path == prefix+"/health/deep" || r.URL.Path == prefix+"/metrics" {
				opsHandler.ServeHTTP(w, r)
				return
			}
			if r.URL.Path == prefix+"/client-errors" || r.URL.Path == prefix+"/mcp/cover" ||
				r.URL.Path == prefix+"/mcp/attachments" || strings.HasPrefix(r.URL.Path, prefix+"/mcp/attachments/preview/") {
				publicHandler.ServeHTTP(w, r)
				return
			}
			// Route the subscription API aliases through the same session, CSRF
			// and write protections as their versioned counterparts.
			switch r.URL.Path {
			case "/api/me", "/api/access/recheck", "/api/invites":
				r = r.Clone(r.Context())
				r.URL.Path = prefix + strings.TrimPrefix(r.URL.Path, "/api")
				r.URL.RawPath = ""
			}
			if r.URL.Path == prefix+"/mcp" {
				mcpHandler.ServeHTTP(w, r)
				return
			}
			if isAutomationHookPath(r.URL.Path) {
				hooksHandler.ServeHTTP(w, r)
				return
			}
			if r.URL.Path == prefix+"/ready" || r.URL.Path == prefix+"/health" || r.URL.Path == prefix+"/access/subscribe" || r.URL.Path == prefix+"/info" || r.URL.Path == prefix+"/expenses/csv/example" {
				mux.ServeHTTP(w, r)
				return
			}
			withSession.ServeHTTP(w, r)
			return
		}
		if serveCrawlerMetadata(w, r, config.WebDistDir, issuer) {
			return
		}
		serveFrontend(w, r, config.WebDistDir, webPolicy)
	}))
}

// Keep liveness independent of SQLite. Readiness reads a real table without exposing data.
func (a *opsAPI) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), time.Second)
	defer cancel()
	if err := a.store.Ready(ctx); err != nil {
		sendJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
		return
	}
	sendJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func health(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Checkin-Garage-Scope", "account")
	w.Header().Set("X-Checkin-Product-Analytics", "1")
	sendJSON(w, http.StatusOK, struct {
		Status string `json:"status"`
	}{"ok"})
}

// Recheck the live checkout switch for previously opened pages. Never use a
// redirect destination from a request or forward login/invitation parameters.
func (a *authAPI) subscribe(w http.ResponseWriter, r *http.Request) {
	target := a.auth.Gate().TributeURL()
	if target == "" {
		target = "/?auth=access_unavailable"
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, target, http.StatusFound)
}

type ShopLinksConfig struct {
	KolesaDaromCPATemplate string `json:"kolesaDaromCpaTemplate,omitempty"`
	PartsAppURL            string `json:"partsAppUrl,omitempty"`
}

type SessionResponse struct {
	auth.Session
	BillingEnabled      bool             `json:"billingEnabled,omitempty"`
	Features            ModuleFeatures   `json:"features"`
	ShopLinks           *ShopLinksConfig `json:"shopLinks,omitempty"`
	AIInsightsAvailable bool             `json:"aiInsightsAvailable,omitempty"`
}

func (a *authAPI) session(w http.ResponseWriter, r *http.Request) {
	a.store.RenewDADGPay(r.Context(), a.auth.UserID(r.Context()))
	session, err := a.auth.Session(r.Context())
	if err != nil {
		internalError(w, r, err)
		return
	}
	response := SessionResponse{Session: session, Features: a.features}
	if session.Authenticated && session.User != nil {
		response.BillingEnabled = a.billingEnabled
		response.AIInsightsAvailable = session.User.AllowsAnalyticsInsights() && a.ai.HasAssistant()
		if a.shopLinks != (ShopLinksConfig{}) {
			response.ShopLinks = &a.shopLinks
		}
		source := "web"
		if a.auth.IsMiniAppSession(r.Context()) {
			source = "miniapp"
		}
		ctx := store.WithAnalyticsSource(r.Context(), source)
		now := time.Now()
		if err := a.store.RecordAnalyticsActivity(ctx, session.User.ID, now); err != nil {
			slog.Error("record web analytics activity", "error", err)
		}
		a.store.RecordRetentionInteraction(ctx, session.User.ID, 0, store.RetentionSessionActive, "", "", now)
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *authAPI) localLogin(w http.ResponseWriter, r *http.Request) {
	if !a.auth.LocalEnabled() {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
		return
	}
	var input struct {
		Key string `json:"key"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := a.auth.LocalLogin(r.Context(), input.Key); err != nil {
		if errors.Is(err, auth.ErrInvalidLogin) {
			sendError(w, http.StatusUnauthorized, "invalid_login", "Неверный ключ входа.", "")
		} else {
			internalError(w, r, err)
		}
		return
	}
	a.session(w, r)
}

func (a *authAPI) devLogin(w http.ResponseWriter, r *http.Request) {
	if !a.auth.DevEnabled() {
		sendError(w, http.StatusNotFound, "not_found", "Маршрут не найден.", "")
		return
	}
	var input struct {
		TelegramID  *int64 `json:"telegramId"`
		DisplayName string `json:"displayName"`
	}
	if r.Body != http.NoBody && r.ContentLength != 0 && !decodeJSON(w, r, &input) {
		return
	}
	var telegramID int64
	if input.TelegramID != nil {
		telegramID = *input.TelegramID
		if telegramID <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите положительный Telegram ID.", "telegramId")
			return
		}
	}
	if err := a.auth.DevLogin(r.Context(), telegramID, input.DisplayName); err != nil {
		internalError(w, r, err)
		return
	}
	a.session(w, r)
}

func skipsActorWriteGate(r *http.Request) bool {
	path := r.URL.Path
	if strings.HasPrefix(path, prefix+"/cars/") {
		return true
	}
	if r.Method == http.MethodPost && (path == prefix+"/billing" || path == prefix+"/telemetry/ingest" || path == prefix+"/family/redeem" || path == prefix+"/history-transfers/accept" || path == prefix+"/onboarding/events" || path == prefix+"/transfer-offers/accept") {
		return true
	}
	if r.Method == http.MethodPut && path == prefix+"/onboarding/tour" {
		return true
	}
	if r.Method == http.MethodDelete && (strings.HasPrefix(path, prefix+"/family/invites/") ||
		strings.HasPrefix(path, prefix+"/settings/mcp-tokens/") || path == prefix+"/calendar/feed") {
		return true
	}
	return false
}

func (a *authAPI) allowRequest(w http.ResponseWriter, r *http.Request) bool {
	userID := a.auth.UserID(r.Context())
	if userID == 0 {
		return true
	}
	if r.URL.Path == prefix+"/access/recheck" || r.URL.Path == prefix+"/auth/access/refresh" || r.URL.Path == prefix+"/auth/logout" || r.URL.Path == prefix+"/auth/logout-all" {
		return true
	}
	if needsFreshLogin(r) && !a.auth.Fresh(r.Context()) {
		if a.auth.LocalEnabled() {
			sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново с помощью ключа.", "")
			return false
		}
		sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново через Telegram. В мини-приложении закройте окно и откройте его из меню бота.", "")
		return false
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead || strings.HasPrefix(r.URL.Path, prefix+"/auth/") || skipsActorWriteGate(r) {
		if gate := a.auth.Gate(); gate != nil {
			if err := gate.EnsureFresh(r.Context(), userID); err != nil {
				internalError(w, r, err)
				return false
			}
		}
		return true
	}
	if err := a.ensureWritable(r.Context(), userID); err != nil {
		handleError(w, r, err)
		return false
	}
	return true
}

func (a *authAPI) refreshAccess(w http.ResponseWriter, r *http.Request) {
	userID := a.auth.UserID(r.Context())
	if userID == 0 {
		sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите, чтобы проверить доступ.", "")
		return
	}
	gate := a.auth.Gate()
	if gate == nil {
		a.session(w, r)
		return
	}
	err := gate.Refresh(r.Context(), userID)
	if errors.Is(err, access.ErrRefreshLimited) {
		w.Header().Set("Retry-After", "10")
		sendError(w, http.StatusTooManyRequests, "access_refresh_limited", "Проверка уже выполнялась. Подождите несколько секунд и попробуйте ещё раз.", "")
		return
	}
	if errors.Is(err, access.ErrMembershipUnavailable) {
		a.authError(w, r, err)
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.session(w, r)
}

func needsFreshLogin(r *http.Request) bool {
	path := r.URL.Path
	if r.Method == http.MethodGet {
		return strings.HasSuffix(path, "/expenses/csv/export") || strings.HasSuffix(path, "/expenses/export/all") || path == prefix+"/fleet/export.csv"
	}
	if strings.HasPrefix(path, prefix+"/admin/") && r.Method != http.MethodHead {
		return true
	}
	if r.Method != http.MethodPost {
		return false
	}
	switch path {
	case prefix + "/invites", prefix + "/settings/mcp-tokens", prefix + "/history-transfers/accept", prefix + "/calendar/feed":
		return true
	}
	return strings.HasSuffix(path, "/family/invites") || strings.HasSuffix(path, "/service-book/share") ||
		strings.HasSuffix(path, "/service-book/transfer") || strings.HasSuffix(path, "/transfer-offers") || strings.HasSuffix(path, "/sto-link") ||
		strings.HasSuffix(path, "/automation-tokens") || strings.HasSuffix(path, "/inbound-email")
}

func (a *authAPI) logoutAll(w http.ResponseWriter, r *http.Request) {
	if err := a.auth.LogoutAll(r.Context()); err != nil {
		if errors.Is(err, auth.ErrInvalidLogin) {
			sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите в аккаунт.", "")
			return
		}
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *authAPI) logout(w http.ResponseWriter, r *http.Request) {
	if err := a.auth.Sessions.Destroy(r.Context()); err != nil {
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func sanitizeLaunchQuery(values url.Values) url.Values {
	launch := make(url.Values)
	if values.Get("transfer") == "1" {
		launch.Set("transfer", "1")
	}
	for _, key := range []string{"car", "tab", "item", "expense", "symptoms", "action", "bank", "month", "estimateId"} {
		if value := values.Get(key); value != "" {
			launch.Set(key, value)
		}
	}
	if ref := values.Get("notification"); retentionRef.MatchString(ref) {
		launch.Set("notification", ref)
	}
	return launch
}

func (a *authAPI) telegramLogin(w http.ResponseWriter, r *http.Request) {
	location, err := a.auth.StartTelegram(r.Context(), r.URL.Query().Get("return_to"))
	if err != nil {
		a.authError(w, r, err)
		return
	}
	values := r.URL.Query()
	launch := sanitizeLaunchQuery(values)
	if !launch.Has("transfer") && len(values["admin"]) == 1 {
		switch section := values.Get("admin"); section {
		case "users", "invites", "analytics", "ops":
			launch = url.Values{"admin": {section}}
		}
	}
	a.auth.Sessions.Put(r.Context(), "oidc.launchQuery", launch.Encode())
	http.Redirect(w, r, location, http.StatusFound)
}

func (a *authAPI) telegramCallback(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	basePath := a.auth.Sessions.GetString(r.Context(), "oidc.returnTo")
	if basePath == "" {
		basePath = "/"
	}
	launch := url.URL{Path: basePath, RawQuery: a.auth.Sessions.GetString(r.Context(), "oidc.launchQuery")}
	// Only the section saved before leaving for Telegram can choose the return page.
	if section := launch.Query().Get("admin"); section != "" {
		launch = url.URL{Path: "/admin"}
		if section != "users" {
			launch.Path += "/" + section
		}
	}
	mcpRequest := a.auth.Sessions.GetString(r.Context(), "oidc.mcp")
	err := a.auth.FinishTelegram(r.Context(), query.Get("state"), query.Get("code"), launch.Query().Get("transfer") == "1")
	switch {
	case err == nil:
		a.auth.Sessions.Remove(r.Context(), "oidc.returnTo")
		a.auth.Sessions.Remove(r.Context(), "oidc.launchQuery")
		if launch.Query().Get("mcp") == "1" && mcpRequest != "" {
			a.auth.Sessions.Put(r.Context(), "mcp.resume", mcpRequest)
			launch = url.URL{Path: authorizePath}
		}
	case errors.Is(err, store.ErrBetaClosed), errors.Is(err, access.ErrAccessRequired),
		errors.Is(err, access.ErrMembershipUnavailable), errors.Is(err, auth.ErrInvalidLogin):
		result := "invalid_login"
		switch {
		case errors.Is(err, access.ErrAccessRequired):
			result = "access_required"
		case errors.Is(err, access.ErrMembershipUnavailable):
			result = "access_unavailable"
		case errors.Is(err, store.ErrBetaClosed):
			result = "closed_beta"
		}
		values := launch.Query()
		values.Set("auth", result)
		launch.RawQuery = values.Encode()
	default:
		a.authError(w, r, err)
		return
	}
	http.Redirect(w, r, launch.String(), http.StatusFound)
}

func (a *authAPI) dadgLogin(w http.ResponseWriter, r *http.Request) {
	values := r.URL.Query()
	launch := sanitizeLaunchQuery(values)
	location, err := a.auth.StartDADG(r.Context(), values.Get("return_to"), launch.Encode(), values.Get("reauth") == "1")
	if err != nil {
		a.authError(w, r, err)
		return
	}
	http.Redirect(w, r, location, http.StatusFound)
}

func (a *authAPI) dadgLink(w http.ResponseWriter, r *http.Request) {
	if a.auth.UserID(r.Context()) <= 0 {
		sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите, чтобы привязать DADG ID.", "")
		return
	}
	returnTo := r.URL.Query().Get("return_to")
	var handoff bool
	if r.Body != nil {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBodyBytes))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст или уменьшите файл и попробуйте снова.", "")
			} else {
				sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать переданные данные. Обновите страницу и повторите действие.", "")
			}
			return
		}
		if len(bytes.TrimSpace(raw)) > 0 {
			var input struct {
				ReturnTo string `json:"returnTo"`
				Handoff  bool   `json:"handoff"`
			}
			if !decodeJSONReader(w, bytes.NewReader(raw), &input) {
				return
			}
			if strings.TrimSpace(input.ReturnTo) != "" {
				returnTo = input.ReturnTo
			}
			handoff = input.Handoff
		}
	}
	if !a.auth.FreshForDADGLink(r.Context(), handoff) {
		if a.auth.LocalEnabled() {
			sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново с помощью ключа.", "")
			return
		}
		sendError(w, http.StatusForbidden, "reauth_required", "Войдите заново через Telegram. В мини-приложении закройте окно и откройте его из меню бота.", "")
		return
	}
	var (
		location string
		err      error
	)
	if handoff {
		origin := a.auth.DADGOrigin()
		if origin == "" {
			a.authError(w, r, auth.ErrDADGUnavailable)
			return
		}
		location, err = a.auth.StartDADGLinkHandoff(r.Context(), returnTo, origin)
	} else {
		location, err = a.auth.StartDADGLink(r.Context(), returnTo)
	}
	if err != nil {
		a.authError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		URL string `json:"url"`
	}{URL: location})
}

func (a *authAPI) dadgLinkHandoff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	location, err := a.auth.FinishDADGLinkHandoff(r.Context(), r.URL.Query().Get("token"))
	if err != nil {
		if errors.Is(err, auth.ErrDADGInvalidLogin) {
			http.Redirect(w, r, dadgAuthRedirect(a.auth.DefaultReturnTo(), "invalid_login"), http.StatusFound)
			return
		}
		a.authError(w, r, err)
		return
	}
	http.Redirect(w, r, location, http.StatusFound)
}

func dadgAuthRedirect(returnTo, result string) string {
	if result == "" {
		return returnTo
	}
	u, err := url.Parse(returnTo)
	if err != nil {
		return returnTo + "?auth=" + result
	}
	q := u.Query()
	q.Set("auth", result)
	u.RawQuery = q.Encode()
	return u.String()
}

func (a *authAPI) dadgCallback(w http.ResponseWriter, r *http.Request) {
	var result auth.DADGResult
	var err error
	if r.URL.Query().Has("link_proof") {
		result, err = a.auth.FinishDADGLinkConfirm(r.Context(), r.URL.Query())
	} else {
		result, err = a.auth.FinishDADG(r.Context(), r.URL.Query())
		if err == nil && result.LinkConfirmURL != "" {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			http.Redirect(w, r, result.LinkConfirmURL, http.StatusFound)
			return
		}
	}
	returnTo := result.ReturnTo
	if returnTo == "" {
		returnTo = "/"
	}
	switch {
	case err == nil && result.Linked:
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "dadg_linked"), http.StatusFound)
	case err == nil:
		http.Redirect(w, r, returnTo, http.StatusFound)
	case errors.Is(err, store.ErrDADGIdentityTaken):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "dadg_taken"), http.StatusFound)
	case errors.Is(err, store.ErrDADGAlreadyLinked):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "dadg_already_linked"), http.StatusFound)
	case errors.Is(err, access.ErrAccessRequired):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "access_required"), http.StatusFound)
	case errors.Is(err, store.ErrBetaClosed):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "closed_beta"), http.StatusFound)
	case errors.Is(err, auth.ErrDADGInvalidLogin):
		http.Redirect(w, r, dadgAuthRedirect(returnTo, "invalid_login"), http.StatusFound)
	default:
		a.authError(w, r, err)
	}
}

func (a *authAPI) telegramMiniApp(w http.ResponseWriter, r *http.Request) {
	var input struct {
		InitData string `json:"initData"`
		Transfer bool   `json:"transfer"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.InitData) == "" {
		sendError(w, http.StatusBadRequest, "invalid_login", "Отсутствуют данные запуска Telegram.", "initData")
		return
	}
	if err := a.auth.FinishMiniApp(r.Context(), input.InitData, input.Transfer); err != nil {
		a.authError(w, r, err)
		return
	}
	a.session(w, r)
}

func (a *authAPI) authError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrUnavailable):
		sendError(w, http.StatusServiceUnavailable, "oidc_unavailable", "Вход через Telegram сейчас недоступен. Попробуйте ещё раз через минуту.", "")
	case errors.Is(err, auth.ErrDADGUnavailable):
		sendError(w, http.StatusServiceUnavailable, "dadg_unavailable", "Вход через DADG ID сейчас недоступен. Попробуйте ещё раз через минуту.", "")
	case errors.Is(err, auth.ErrInvalidLogin), errors.Is(err, auth.ErrDADGInvalidLogin):
		sendError(w, http.StatusBadRequest, "invalid_login", "Ссылка входа устарела. Начните вход заново.", "")
	case errors.Is(err, auth.ErrMiniAppUnavailable):
		sendError(w, http.StatusServiceUnavailable, "miniapp_unavailable", "Вход из Telegram сейчас недоступен. Попробуйте ещё раз через минуту.", "")
	case errors.Is(err, auth.ErrExpiredInitData):
		sendError(w, http.StatusUnauthorized, "init_data_expired", "Данные входа Telegram устарели. Откройте приложение из меню бота заново.", "")
	case errors.Is(err, auth.ErrInvalidInitData):
		sendError(w, http.StatusUnauthorized, "invalid_init_data", "Не удалось проверить данные Telegram. Откройте приложение из меню бота заново.", "")
	case errors.Is(err, store.ErrBetaClosed):
		sendError(w, http.StatusForbidden, "closed_beta", store.BetaClosedMessage, "")
	case errors.Is(err, access.ErrAccessRequired):
		sendAccessRequired(w, a.auth.Gate())
	case errors.Is(err, access.ErrMembershipUnavailable):
		sendError(w, http.StatusServiceUnavailable, "access_unavailable", "Не удалось проверить доступ. Попробуйте ещё раз через минуту.", "")
	default:
		internalError(w, r, err)
	}
}

func sendAccessRequired(w http.ResponseWriter, gate *access.Gate) {
	tributeURL := ""
	if gate != nil {
		tributeURL = gate.TributeURL()
	}
	sendJSON(w, http.StatusForbidden, map[string]any{
		"error": map[string]string{
			"code": "access_required", "message": "Воспользуйтесь приглашением или проверьте подписку.",
			"tributeUrl": tributeURL,
		},
		"access": map[string]any{"role": "no_access", "read_only": true, "max_cars": 0, "invites_left": 0, "subscribe_url": tributeURL},
	})
}

func handleError(w http.ResponseWriter, r *http.Request, err error) {
	var validation *domain.ValidationError
	switch {
	case errors.As(err, &validation):
		sendError(w, http.StatusBadRequest, "validation_error", validation.Message, validation.Field)
	case errors.Is(err, store.ErrNotFound):
		sendError(w, http.StatusNotFound, "not_found", "Запись не найдена.", "")
	case errors.Is(err, domain.ErrAccessReadOnly):
		sendError(w, http.StatusForbidden, "READ_ONLY", "Гараж сейчас только для просмотра. Продлите подписку, чтобы снова менять данные.", "")
	case errors.Is(err, store.ErrMediaQuotaExceeded):
		sendError(w, http.StatusRequestEntityTooLarge, "media_quota_exceeded", "Достигнут лимит хранилища для этого автомобиля. Удалите лишние файлы и попробуйте снова.", "file")
	case errors.Is(err, store.ErrCarForbidden):
		sendError(w, http.StatusForbidden, "forbidden", "Эту машину может менять только владелец гаража.", "")
	case errors.Is(err, store.ErrRecordForbidden):
		sendError(w, http.StatusForbidden, "forbidden", "Можно изменять и удалять только свои записи.", "")
	case errors.Is(err, store.ErrFamilyForbidden):
		sendError(w, http.StatusForbidden, "forbidden", "Семейный доступ настраивает владелец гаража.", "")
	case errors.Is(err, store.ErrFamilyLimit):
		sendError(w, http.StatusConflict, "family_limit", "В семье уже три участника. Отзовите приглашение или исключите кого-то, чтобы пригласить ещё.", "")
	case errors.Is(err, store.ErrInviteRevoked):
		sendError(w, http.StatusConflict, "invite_revoked", "Это приглашение отозвано.", "")
	case errors.Is(err, store.ErrInviteRedeemed):
		sendError(w, http.StatusConflict, "invite_redeemed", "Приглашение уже принято.", "")
	case errors.Is(err, store.ErrInviteInvalid):
		sendError(w, http.StatusBadRequest, "invite_invalid", "Приглашение недействительно или уже использовано.", "")
	case errors.Is(err, store.ErrInvitesUnavailable):
		sendError(w, http.StatusServiceUnavailable, "invites_unavailable", "Приглашения через бота недоступны.", "")
	case errors.Is(err, store.ErrCarLimit):
		sendError(w, http.StatusForbidden, "car_limit_reached", "Достигнут лимит активных машин. Освободите место в гараже, чтобы продолжить.", "")
	case errors.Is(err, store.ErrHistoryEmpty):
		sendError(w, http.StatusConflict, "history_empty", "У машины пока нет технической истории для передачи.", "")
	case errors.Is(err, store.ErrHistoryTransferred):
		sendError(w, http.StatusConflict, "history_transferred", "Покупатель уже принял историю этой машины.", "")
	case errors.Is(err, store.ErrTransferOfferUnavailable):
		sendError(w, http.StatusConflict, "transfer_offer_unavailable", "Предложение о передаче уже недоступно. Запросите новую ссылку у владельца.", "")
	case errors.Is(err, store.ErrOnboardingClosed):
		sendError(w, http.StatusConflict, "onboarding_closed", "Настройка уже завершена или машина в архиве. Обновите страницу.", "")
	case errors.Is(err, store.ErrCarNotArchived):
		sendError(w, http.StatusConflict, "car_not_archived", "Перед удалением отправьте машину в архив.", "")
	case errors.Is(err, store.ErrCheatSheetConflict):
		sendError(w, http.StatusConflict, "cheat_sheet_conflict", "Шпаргалка была изменена в другой вкладке. Обновите данные перед сохранением.", "")
	case errors.Is(err, pilot.ErrConflict):
		sendError(w, http.StatusConflict, "pilot_conflict", "Условия заявки изменились. Обновите предложения и проверьте остатки.", "")
	case errors.Is(err, pilot.ErrFuelCheckoutConflict):
		sendError(w, http.StatusConflict, "fuel_checkout_conflict", "Заказ заправки уже завершён с другим результатом.", "")
	case errors.Is(err, pilot.ErrFuelCheckoutUnavailable):
		sendError(w, http.StatusBadGateway, "fuel_checkout_unavailable", "Провайдер заправки временно недоступен.", "")
	case errors.Is(err, store.ErrAlreadyResolved):
		sendError(w, http.StatusConflict, "already_resolved", "Проблема уже закрыта.", "")
	case errors.Is(err, store.ErrWorkOrderConflict):
		sendError(w, http.StatusConflict, "work_order_conflict", "Платёж изменился или визит уже подтверждён. Обновите данные и проверьте наряд.", "")
	case errors.Is(err, store.ErrRetrofitConflict):
		sendError(w, http.StatusConflict, "retrofit_conflict", "Проект уже изменился. Откройте свежую версию и проверьте план.", "version")
	case errors.Is(err, store.ErrRetrofitExpenseTaken):
		sendError(w, http.StatusConflict, "retrofit_expense_taken", "Один из расходов уже добавлен в другой проект. Проверьте выбранные расходы.", "expenseIds")
	case errors.Is(err, store.ErrTripSplitConflict):
		sendError(w, http.StatusConflict, "trip_split_conflict", "Изменились расходы или состав участников. Обновите расчёт.", "revision")
	case errors.Is(err, store.ErrCSVChanged):
		sendError(w, http.StatusConflict, "csv_changed", "Файл или журнал изменились с момента проверки. Проверьте таблицу ещё раз.", "token")
	case errors.Is(err, store.ErrTripConflict):
		sendError(w, http.StatusConflict, "trip_conflict", "Поездка уже начата или завершена. Обновите список поездок.", "")
	case errors.Is(err, store.ErrTemplateOccurrenceUnavailable):
		sendError(w, http.StatusConflict, "template_occurrence_unavailable", "Этот платёж уже обработан или срок ещё не наступил.", "dueDate")
	case errors.Is(err, store.ErrIdempotencyConflict):
		sendError(w, http.StatusBadRequest, "validation_error", "Ключ уже использован для другой операции.", "Idempotency-Key")
	case errors.Is(err, store.ErrInboundDraftUndoUnavailable):
		sendError(w, http.StatusConflict, "draft_undo_unavailable", "Срок отмены истёк или расход уже изменён или связан.", "")
	case errors.Is(err, store.ErrInboundDraftClosed):
		sendError(w, http.StatusConflict, "draft_closed", "Этот черновик чека уже обработан или скрыт.", "")
	case errors.Is(err, reminders.ErrUnavailable):
		sendError(w, http.StatusServiceUnavailable, "bot_unavailable", "Бот для напоминаний не настроен.", "")
	case errors.Is(err, store.ErrDTCDraftPromoted):
		sendError(w, http.StatusConflict, "dtc_draft_promoted", "Черновик уже преобразован в запись.", "")
	case errors.Is(err, store.ErrDTCDraftDismissed):
		sendError(w, http.StatusConflict, "dtc_draft_dismissed", "Черновик отклонён и не может быть преобразован.", "")
	case errors.Is(err, telemetry.ErrKeyMissing):
		sendError(w, http.StatusServiceUnavailable, "telemetry_unavailable", "Хранилище ключей телеметрии не настроено.", "")
	case errors.Is(err, telemetry.ErrCiphertextInvalid):
		sendError(w, http.StatusServiceUnavailable, "telemetry_unavailable", "Не удалось расшифровать данные подключения.", "")
	case errors.Is(err, telemetry.ErrUnconfigured):
		sendError(w, http.StatusBadRequest, "validation_error", "Подключение не настроено: укажите учётные данные.", "credentials")
	case errors.Is(err, telemetry.ErrProviderNotConfigured):
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите проверенный HTTPS-адрес моста подключения.", "credentials")
	case errors.Is(err, telemetry.ErrUnsafeEndpoint):
		sendError(w, http.StatusBadRequest, "validation_error", "Адрес подключения должен быть публичным HTTPS-адресом.", "credentials")
	case errors.Is(err, telemetry.ErrUnsupportedProvider):
		sendError(w, http.StatusBadRequest, "validation_error", "Этот провайдер телеметрии пока не поддерживает синхронизацию.", "provider")
	case errors.Is(err, telemetry.ErrFetchFailed):
		sendError(w, http.StatusBadGateway, "telemetry_unavailable", "Не удалось получить данные от провайдера телеметрии. Проверьте подключение и повторите попытку.", "")
	case errors.Is(err, telemetry.ErrInvalidResponse):
		sendError(w, http.StatusBadGateway, "telemetry_unavailable", "Провайдер телеметрии вернул некорректные данные.", "")
	default:
		internalError(w, r, err)
	}
}

func internalError(w http.ResponseWriter, r *http.Request, err error) {
	reqID := ops.RequestID(r.Context())
	route := r.Pattern
	if route == "" {
		route = ops.RouteGroup(r.URL.Path)
	}
	code := ops.ErrorCode(err, "http_5xx")
	slog.Error("request failed", "requestId", reqID, "route", route, "code", code)
	if tracker := errorTrackerFromContext(r.Context()); tracker != nil {
		_, _ = tracker.Capture(r.Context(), ops.ErrorEvent{
			Source: "server_http", Code: code, Route: route,
		})
	}
	sendError(w, http.StatusInternalServerError, "internal_error", "Не удалось выполнить действие. Попробуйте ещё раз — введённые данные сохранятся.", "")
}
