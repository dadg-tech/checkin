package httpapi

import (
	"net/http"
	"path/filepath"
	"strings"

	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/bmwcover"
	"checkin/server/internal/domain"
	"checkin/server/internal/fines"
	"checkin/server/internal/fxrates"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/market"
	"checkin/server/internal/ops"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
	"checkin/server/internal/telemetry"
	"checkin/server/internal/uploads"
	"checkin/server/internal/webhooks"
)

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

func buildAPI(db *store.Store, authService *auth.Service, config *Config) *API {
	if config.Files == nil {
		config.Files = uploads.WrapEncrypted(uploads.NewLocal(filepath.Join(config.DataDir, "uploads")), nil)
	}
	if config.AI == nil {
		if config.OpenAIEnv != nil {
			config.AI = ai.NewFromEnv(config.OpenAIEnv, db, db)
		} else {
			config.AI = ai.New(ai.Config{}, db, db)
		}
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
	telemetryRegistry := config.TelemetryRegistry
	if telemetryRegistry == nil {
		telemetryRegistry = telemetry.DefaultRegistry()
	}
	webhookCipher, _ := webhooks.ParseKey(strings.TrimSpace(config.WebhookSecretKey))
	channelService := config.Reminders
	if channelService == nil {
		channelService, _ = reminders.New(db, nil, "", nil)
	}
	return &API{
		channels:     &notificationChannelsAPI{store: db.GarageRepo, auth: authService, service: channelService},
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
}

func registerAccountRoutes(a *API, mux *http.ServeMux, authService *auth.Service, invitations *store.Invitations) {
	features := a.integrationsAPI.features
	register(mux, prefix+"/club/poll", route{"GET", moduleRoute(features.Club, a.clubPoll)}, route{"POST", moduleRoute(features.Club, a.clubPoll)})
	register(mux, prefix+"/club/services", route{"GET", moduleRoute(features.Club, a.clubServices)})
	register(mux, prefix+"/club/services/{serviceId}/review", route{"PUT", moduleRoute(features.Club, a.clubServices)}, route{"DELETE", moduleRoute(features.Club, a.clubServices)})
	register(mux, prefix+"/settings/notifications", route{"PATCH", a.updateNotifications})
	channels := a.channels
	register(mux, prefix+"/notifications/channels", route{"GET", channels.state}, route{"PATCH", channels.patch})
	register(mux, prefix+"/notifications/channels/web-push/subscriptions", route{"POST", channels.registerDevice})
	register(mux, prefix+"/notifications/channels/web-push/subscriptions/{id}", route{"DELETE", channels.deleteDevice})
	register(mux, prefix+"/notifications/channels/web-push/unsubscribe", route{"POST", channels.unsubscribeDevice})
	register(mux, prefix+"/notifications/channels/web-push/renew", route{"POST", channels.renewDevice})
	register(mux, prefix+"/notifications/channels/web-push/test", route{"POST", channels.test(domain.ChannelWebPush)})
	register(mux, prefix+"/notifications/channels/ntfy", route{"PUT", channels.saveNtfy}, route{"DELETE", channels.deleteNtfy})
	register(mux, prefix+"/notifications/channels/ntfy/test", route{"POST", channels.test(domain.ChannelNtfy)})
	register(mux, prefix+"/notifications/channels/email/verify-request", route{"POST", channels.requestEmail})
	register(mux, prefix+"/notifications/channels/email/verify-confirm", route{"POST", channels.confirmEmail})
	register(mux, prefix+"/notifications/channels/email", route{"DELETE", channels.deleteEmail})
	register(mux, prefix+"/notifications/channels/email/test", route{"POST", channels.test(domain.ChannelEmail)})
	register(mux, prefix+"/calendar/feed", route{"GET", a.calendarFeed}, route{"POST", a.createCalendarFeed}, route{"PATCH", a.updateCalendarFeed}, route{"DELETE", a.revokeCalendarFeed})
	register(mux, prefix+"/settings/mcp-tokens", route{"GET", a.mcpTokens}, route{"POST", a.issueMCPToken})
	register(mux, prefix+"/settings/mcp-tokens/{id}", route{"DELETE", a.revokeMCPToken})
	register(mux, prefix+"/webhooks", route{"GET", a.webhooks.list}, route{"POST", a.webhooks.create})
	register(mux, prefix+"/webhooks/{id}", route{"PATCH", a.webhooks.update}, route{"DELETE", a.webhooks.remove})
	register(mux, prefix+"/webhooks/{id}/deliveries", route{"GET", a.webhooks.deliveries})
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
	invites := inviteRoutes{authService, invitations}
	register(mux, prefix+"/invites", route{"GET", invites.status}, route{"POST", invites.create})
	register(mux, prefix+"/family", route{"GET", a.familyStatus})
	register(mux, prefix+"/family/invites/{id}", route{"DELETE", a.revokeFamilyInvite})
	register(mux, prefix+"/family/redeem", route{"POST", a.redeemFamilyInvite})
	register(mux, prefix+"/fx/rate", route{"GET", a.fx.rate})
	mux.Handle(prefix+"/admin/", a.adminHandler())
	register(mux, prefix+"/maintenance-templates", route{"GET", a.maintenanceTemplates})
	register(mux, prefix+"/vin/decode", route{"GET", a.vinDecode})
	register(mux, prefix+"/fleet/overview", route{"GET", a.fleetOverview})
	register(mux, prefix+"/fleet/profile", route{"GET", a.getFleetProfile}, route{"PUT", a.saveFleetProfile})
	register(mux, prefix+"/fleet/export.csv", route{"GET", a.exportFleetCSV})
	register(mux, prefix+"/onboarding/events", route{"POST", a.recordOnboardingEvent})
	register(mux, prefix+"/onboarding/tour", route{"PUT", a.saveInterfaceTour})
	register(mux, prefix+"/bmw-covers", route{"GET", moduleRoute(features.BMW, a.bmwCovers)})
	register(mux, prefix+"/history-transfers/accept", route{"POST", a.acceptHistoryTransfer})
	register(mux, prefix+"/transfer-offers/accept", route{"POST", a.acceptTransferOffer})
}

func registerCarRoutes(a *API, mux *http.ServeMux, publicURL string, pilotEnabled bool) {
	register(mux, prefix+"/cars", route{"GET", a.cars}, route{"POST", a.createCar})
	register(mux, prefix+"/garage/overview", route{"GET", a.garageOverview})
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
	registerCar("/obd-trips", route{"GET", a.listOBDTrips})
	registerCar("/obd-trips/{id}", route{"GET", a.obdTrip})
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
	registerCar("/pilot", route{"GET", moduleRoute(pilotEnabled, a.pilotBoard)}, route{"POST", moduleRoute(pilotEnabled, a.createPilot)})
	registerCar("/pilot/{id}/{action}", route{"POST", moduleRoute(pilotEnabled, a.pilotAction)})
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
	registerCar("/expenses/creation/status", route{"GET", a.expenseByKey})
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
	registerCar("/service-book/share-preview", route{"GET", a.previewDossier(publicURL)})
	registerCar("/service-book/share", route{"POST", a.shareDossier}, route{"DELETE", a.revokeDossier})
	registerCar("/service-book/transfer", route{"POST", a.createHistoryTransfer}, route{"DELETE", a.revokeHistoryTransfer})
	registerCar("/transfer-offers", route{"POST", a.createTransferOffer}, route{"GET", a.listTransferOffers})
	registerCar("/transfer-offers/{offerId}", route{"DELETE", a.revokeTransferOffer})
	registerCar("/sto-link", route{"GET", a.stoLinkState}, route{"POST", a.createStoLink}, route{"DELETE", a.revokeStoLink})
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
}

func registerHookAndOpsRoutes(a *API) (http.Handler, http.Handler) {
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
	register(hooksMux, prefix+"/hooks/telemetry", route{"POST", a.withAutomationScope(domain.AutomationTelemetry, a.hookTelemetry)})
	register(hooksMux, prefix+"/hooks/obd-trips", route{"POST", a.withAutomationScope(domain.AutomationTelemetry, a.hookOBDTrip)})
	hooksHandler := protectAutomationHook(hooksMux)
	opsMux := http.NewServeMux()
	register(opsMux, prefix+"/health/deep", route{"GET", a.deepHealth})
	register(opsMux, prefix+"/metrics", route{"GET", a.metricsHandler})
	return hooksHandler, a.protectOps(opsMux)
}

func buildRootHandler(a *API, mux *http.ServeMux, authService *auth.Service, config Config, oauth mcpOAuth, oauthPublic, mcpHandler, hooksHandler, opsHandler http.Handler) http.Handler {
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
		if serveCrawlerMetadata(w, r, config.WebDistDir, oauth.issuer) {
			return
		}
		serveFrontend(w, r, config.WebDistDir, webPolicy)
	}))
}
