import { displayCarName } from "./lib/car-name.ts";
import { useLayoutEffect } from "react";
import { setWorkspaceCurrency } from "./lib/money.ts";
import { t } from "./lib/i18n.ts";
import { useModuleFeatures } from "./lib/module-features.ts";
import "./styles/garage.css";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  CarOption,
  ExpenseCategory,
  SessionAccess,
  User,
} from "@shared/types";
import { LazySheet } from "./components/LazySheet.tsx";
import { SheetHost } from "./components/SheetHost.ts";
import { SheetNotice } from "./components/DraggableSheet.tsx";
import { AccessBanner } from "./components/AccessBanner.tsx";
import { GarageUpdateNotice } from "./components/UpdateNotice.tsx";
import { GaragePanel } from "./components/GaragePanel.tsx";
import { OfflineQueueBanner } from "./components/OfflineBanner.tsx";
import { getErrorMessage, isConnectionError } from "./lib/api.ts";
import { OverviewTab } from "./components/OverviewTab.tsx";
import { ToastPill } from "./components/ToastPill.tsx";
import { UserProfile } from "./components/UserProfile.tsx";
import {
  accountReadOnly,
  carAccessState,
  GarageAccessProvider,
  useGarageAccess,
} from "./lib/garage-access.tsx";
import { CarScopeContext, defaultCarName, useCarScope } from "./lib/car-scope.ts";
import { FreshExpense } from "./components/ExpenseFeedback.ts";
import { todayIso } from "./lib/date.ts";
import type { GarageDeepLink } from "./lib/garage-link.ts";
import { telegramHaptic } from "./lib/telegram.ts";
import { useExpenseJournal } from "./features/expenses/useExpenseJournal.ts";
import { useGarageMaintenance } from "./features/maintenance/useGarageMaintenance.ts";
import { useGarageOnboarding } from "./features/onboarding/useGarageOnboarding.ts";
import type { PwaInstallState } from "./lib/pwa.ts";
import { useCarDetails } from "./features/garage/useCarDetails.ts";
import { useGarageSelection } from "./features/garage/useGarageSelection.ts";
import type { ThemePreference } from "./lib/theme.ts";
import { TabFiltersContext, useTabScroll, type TabFilters, type TabId } from "./lib/tab-memory.ts";
import { GarageSheets } from "./features/garage/GarageSheets.tsx";
import { useGarageSheets, type ServiceBookOrigin } from "./features/garage/useGarageSheets.ts";
import { useExpenseForms } from "./features/expenses/useExpenseForms.ts";
import { useExpenseImports } from "./features/expenses/ImportSheets.tsx";
import { useMaintenanceForms } from "./features/maintenance/useMaintenanceForms.ts";
import { useOnboardingActions } from "./features/onboarding/useOnboardingActions.ts";
import { useWorkspaceViewport, useIdleTabWarmup } from "./app/useWorkspaceViewport.ts";
import { useLaunchLinkEffect } from "./app/useLaunchLinkEffect.ts";
import { TABS, WorkspaceSidebar, WorkspaceBottomBar, type PrimaryTabId } from "./app/WorkspaceChrome.tsx";
import { GarageEmptyState, loadingShell } from "./app/GarageEmptyState.tsx";

const loadMaintenance = () => import("./components/MaintenanceTab.tsx");
const MaintenanceTab = lazy(() => loadMaintenance().then((m) => ({ default: m.MaintenanceTab })));
const loadJournal = () => import("./components/JournalTab.tsx");
const JournalTab = lazy(() => loadJournal().then((m) => ({ default: m.JournalTab })));
const ParkingSheet = lazy(() => import("./components/ParkingSheet.tsx"));
const CarHistory = lazy(() => import("./components/CarHistory.tsx"));
const loadExpenses = () => import("./components/ExpensesTab.tsx");
const ExpensesTab = lazy(() => loadExpenses().then((m) => ({ default: m.ExpensesTab })));
const ServiceBook = lazy(() =>
  import("./components/ServiceBook.tsx").then((m) => ({ default: m.ServiceBook })),
);
const GaragePortfolioView = lazy(() =>
  import("./components/GaragePortfolioView.tsx").then((m) => ({ default: m.GaragePortfolioView })),
);

interface GarageWorkspaceProps {
  aiInsightsAvailable?: boolean;
  user: User;
  access?: SessionAccess;
  botUsername?: string;
  onOpenAdmin?: () => void;
  profileRef: (button: HTMLButtonElement | null) => void;
  invitationsEnabled: boolean;
  dadgIdEnabled: boolean;
  dadgLinked: boolean;
  inMiniApp: boolean;
  startParam: string | null;
  installState: PwaInstallState;
  tgReadyTick: number;
  isOnline: boolean;
  themePref: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
  onRetryConnection: () => void;
  onLoggedOut: () => void;
}

export default function GarageWorkspace({ startParam, onOpenAdmin, invitationsEnabled, onLoggedOut, ...props }: GarageWorkspaceProps) {
  const inheritedAccess = useGarageAccess();
  const { user, isOnline, onRetryConnection } = props;
  const {
    carsQuery, cars, activeCars, selectedCar, scope, selectCar, focusAfterSelection, launchLink, showLinkError,
  } = useGarageSelection({ user, access: props.access, startParam, tgReadyTick: props.tgReadyTick });
  const [tab, setTab] = useState<TabId | null>(null);
  const [portfolioOpen, setPortfolioOpen] = useState(false);
  const currency = scope?.currency ?? "RUB";
  const selectedId = scope?.carId;
  const [display, setDisplay] = useState<{ carId?: number; currency: string }>({ currency: "RUB" });
  useLayoutEffect(() => {
    setWorkspaceCurrency(currency);
    setDisplay({ carId: selectedId, currency });
    return () => setWorkspaceCurrency("RUB");
  }, [currency, selectedId]);
  const personalReadOnly = accountReadOnly(props.access);
  const accessValue = {
    ...inheritedAccess,
    ...carAccessState(selectedCar, personalReadOnly),
    userId: user.id,
  };
  const activeCar = selectedCar && selectedCar.archivedAt === null ? selectedCar : null;
  const renderProfile = (onClose?: () => void) => (
    <UserProfile
      user={user}
      aiInsightsAvailable={props.aiInsightsAvailable}
      access={props.access}
      onOpenAdmin={onOpenAdmin}
      adminButtonRef={onClose ? undefined : props.profileRef}
      onClose={onClose}
      isOnline={isOnline}
      invitationsEnabled={invitationsEnabled}
      dadgIdEnabled={props.dadgIdEnabled}
      dadgLinked={props.dadgLinked}
      activeCar={activeCar}
      cars={cars}
      onLoggedOut={onLoggedOut}
    >
      {carsQuery.data ? (
        <GaragePanel
          user={user}
          cars={cars}
          selectedCarId={selectedCar?.id ?? null}
          readOnly={personalReadOnly}
          onSelectCar={selectCar}
          onOpenPortfolio={() => {
            onClose?.();
            setPortfolioOpen(true);
          }}
        />
      ) : null}
    </UserProfile>
  );

  if (portfolioOpen) {
    return (
      <GarageAccessProvider value={accessValue}>
        <Suspense fallback={loadingShell}>
          <GaragePortfolioView
            userId={user.id}
            cars={cars}
            onBack={() => setPortfolioOpen(false)}
            onSelectCar={(carId) => {
              selectCar(carId);
              setPortfolioOpen(false);
            }}
          />
        </Suspense>
      </GarageAccessProvider>
    );
  }

  if (!scope || !selectedCar) {
    const connectionIssue = !isOnline || isConnectionError(carsQuery.error);
    return (
      <GarageEmptyState
        accessValue={accessValue}
        connectionIssue={connectionIssue}
        isOnline={isOnline}
        onRetryConnection={onRetryConnection}
        showLinkError={showLinkError}
        carsQuery={carsQuery}
        renderProfile={renderProfile}
      />
    );
  }

  // Mount a different car only after its currency is available to memoized summaries.
  // Keep the setup sheet mounted when onboarding assigns the current car's currency.
  if (selectedId !== display.carId && currency !== display.currency) return null;
  return (
    <GarageAccessProvider value={accessValue}>
    <CarScopeContext.Provider value={scope}>
      <CarWorkspace
        key={selectedCar.id}
        {...props}
        cars={cars}
        selectedCar={selectedCar}
        renderProfile={renderProfile}
        activeCars={activeCars}
        launchLink={launchLink}
        showLinkError={showLinkError}
        focusAfterSelection={focusAfterSelection}
        onSelectCar={selectCar}
        onOpenPortfolio={() => setPortfolioOpen(true)}
        tab={tab ?? launchLink?.tab ?? "overview"}
        setTab={setTab}
      />
    </CarScopeContext.Provider>
    </GarageAccessProvider>
  );
}

type CarWorkspaceProps = Omit<GarageWorkspaceProps, "startParam" | "onOpenAdmin" | "invitationsEnabled" | "dadgIdEnabled" | "dadgLinked" | "onLoggedOut"> & {
  cars: CarOption[];
  selectedCar: CarOption;
  renderProfile: (onClose: () => void) => ReactNode;
  activeCars: CarOption[];
  launchLink: GarageDeepLink | null;
  showLinkError: boolean;
  focusAfterSelection: "switcher" | "tab" | null;
  onSelectCar: (id: number, focusSwitcher?: boolean) => void;
  onOpenPortfolio: () => void;
  tab: TabId;
  setTab: (tab: TabId) => void;
};

function CarWorkspace({
  user, access, botUsername, cars, inMiniApp, tgReadyTick, isOnline, themePref, onChangeTheme, onRetryConnection,
  renderProfile, installState, selectedCar, activeCars, launchLink, showLinkError, focusAfterSelection,
  onSelectCar, onOpenPortfolio, tab, setTab, profileRef,
}: CarWorkspaceProps) {
  const { readOnly, manageCar } = useGarageAccess();
  const { api: carApi } = useCarScope();
  const journal = useExpenseJournal(tab, isOnline);
  const {
    month, setMonth, overviewMonth, maxMonth, journalCategory, setJournalCategory,
    showHistory, setHistoryOpen, isJournalTabOpen, setLinkedExpenseId,
    expensesQuery, summaryQuery, overviewSummaryQuery,
    connectionIssue: journalConnectionIssue,
  } = journal;
  const primaryTab: PrimaryTabId = tab === "journal" ? "expenses" : tab === "car" ? "overview" : tab;
  const [scrolled, setScrolled] = useState(false);
  const { useBottomNav, useDesktopSidebar } = useWorkspaceViewport(inMiniApp);
  const [autoOpenMaintenancePlan, setAutoOpenMaintenancePlan] = useState(false);
  const [parkingOpen, setParkingOpen] = useState(false);
  const closeParking = useCallback(() => setParkingOpen(false), []);
  const [pendingScrollTires, setPendingScrollTires] = useState(false);

  const scrollRef = useRef<HTMLElement | null>(null);
  const filters = useMemo<Partial<TabFilters>>(() => ({}), []);
  const prepareScroll = useTabScroll(tab, scrollRef);
  const tabRefs = useRef<Partial<Record<PrimaryTabId, HTMLButtonElement | null>>>({});
  const switcherRef = useRef<HTMLSelectElement>(null);
  const selectionFocusedRef = useRef(false);
  const isArchived = selectedCar.archivedAt !== null;

  const details = useCarDetails({ user, access, cars });
  const { car, carQuery, connectionIssue: carConnectionIssue, openCarSheet, closeCarSheet } = details;
  const maintenance = useGarageMaintenance({ tab, isJournalTabOpen, isArchived, car: carQuery.data });
  const {
    setMaintenanceSheet, maintenanceQuery, serviceLogsQuery, remindersQuery,
    passport, bmw, pilotBoard, connectionIssue: maintenanceConnectionIssue,
    overdueCount, maintenanceBadgeCount, maintenanceUrgency,
  } = maintenance;
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [openSheetCount, setOpenSheetCount] = useState(0);
  const registerOpenSheet = useCallback(() => {
    setOpenSheetCount((count) => count + 1);
    return () => setOpenSheetCount((count) => count - 1);
  }, []);
  const sheetHost = useMemo(() => ({ viewport, registerOpenSheet }), [viewport, registerOpenSheet]);
  const anySheetOpen = openSheetCount > 0;

  const sheets = useGarageSheets({ details, journal, maintenance, primaryTab, tabRefs, scrollRef, tgReadyTick, hasOpenSheet: anySheetOpen });
  const {
    expenseSheet, serviceBookOpen, serviceBookOrigin, handleOpenServiceBook, handleCloseServiceBook,
    closeHistory, handleOpenProfile, handleOpenCarSheet, handleOpenServiceLog, setLinkedItemId,
    setBankSession, setOnboarding, rememberSheetOpener,
  } = sheets;
  const openServiceBook = useCallback((opener?: HTMLElement, origin: ServiceBookOrigin = "service") => {
    handleOpenServiceBook(opener ?? scrollRef.current ?? document.body, origin);
  }, [handleOpenServiceBook, scrollRef]);
  const serviceBookBackLabel = serviceBookOrigin === "car"
    ? t("ServiceBook.backToCar")
    : t("ServiceBook.backToService");

  const addingFromGarage = primaryTab === "overview" && expenseSheet?.mode === "add";
  useIdleTabWarmup({ loadJournal, loadMaintenance, loadExpenses }, addingFromGarage);

  const handleTabChange = useCallback((nextTab: TabId, reset = false) => {
    const normalizedTab: TabId = nextTab === "car" ? "overview" : nextTab;
    setHistoryOpen(false);
    if (normalizedTab !== "maintenance") {
      setAutoOpenMaintenancePlan(false);
    }
    if (reset) {
      if (normalizedTab === "journal") {
        delete filters.search;
        delete filters.jobsOnly;
        delete filters.history;
      }
      if (normalizedTab === "expenses") delete filters.period;
      if (normalizedTab === "maintenance") delete filters.maintenanceView;
    }
    setScrolled(Boolean(prepareScroll(normalizedTab, reset)));
    setLinkedItemId(null);
    setLinkedExpenseId(null);
    setTab(normalizedTab);
  }, [filters, prepareScroll, setTab]);

  const handlePrimaryTabChange = useCallback((nextTab: PrimaryTabId) => {
    if (nextTab !== primaryTab) telegramHaptic("selection");
    if (nextTab === "expenses") {
      handleTabChange(tab === "expenses" ? "expenses" : "journal");
    } else {
      handleTabChange(nextTab);
    }
  }, [handleTabChange, primaryTab, tab]);

  function openHistory() {
    if (primaryTab === "overview") {
      setMonth(overviewMonth);
      setJournalCategory(undefined);
    }
    handleTabChange("journal", primaryTab === "overview");
    setHistoryOpen(true);
    scrollRef.current?.focus({ preventScroll: true });
  }

  const openMaintenanceView = useCallback((view: "plan" | "issues") => {
    filters.maintenanceView = view;
    setAutoOpenMaintenancePlan(false);
    handleTabChange("maintenance", false);
  }, [filters, handleTabChange]);

  const imports = useExpenseImports({ sheets, journal, isArchived, closeCarSheet, handleTabChange });
  const { handleOpenBank } = imports;

  const handleInspectCategory = useCallback(
    (category: ExpenseCategory) => {
      setJournalCategory(category);
      handleTabChange("journal", true);
    },
    [handleTabChange],
  );

  useLaunchLinkEffect({
    carApi,
    launchLink,
    selectedCar,
    isArchived,
    manageCar,
    readOnly,
    handleTabChange,
    setLinkedItemId,
    setMaintenanceSheet,
    setAutoOpenMaintenancePlan,
    setMonth,
    setBankSession,
    setLinkedExpenseId,
    setOnboarding,
    openCarSheet,
    setParkingOpen,
    setPendingScrollTires,
  });

  useEffect(() => {
    if (pendingScrollTires && primaryTab !== "overview") setPendingScrollTires(false);
  }, [pendingScrollTires, primaryTab]);

  useEffect(() => {
    if (!focusAfterSelection || selectionFocusedRef.current) return;
    selectionFocusedRef.current = true;
    const target = focusAfterSelection === "switcher" && switcherRef.current
      ? switcherRef.current
      : tabRefs.current[primaryTab];
    target?.focus({ preventScroll: true });
  }, [focusAfterSelection, primaryTab]);

  const expenseForms = useExpenseForms(sheets, journal);
  const {
    pausedExpense, toast, freshId, showToast, handleOpenAddExpense, handleOpenEditExpense, handleOpenTemplatesSheet,
    pendingQuickTemplateId, handleQuickTemplateTap,
  } = expenseForms;
  const maintenanceForms = useMaintenanceForms({ sheets, maintenance, isOnline, showToast, setLinkedExpenseId });
  const {
    openMaintenanceSheet, openMaintenanceItem, openCompletion, openPostpone, openResolve, openSupply, serviceControls,
  } = maintenanceForms;

  const hasConnectionIssue = !isOnline || carConnectionIssue || journalConnectionIssue || maintenanceConnectionIssue;

  const referenceYear = Number(todayIso().slice(0, 4));
  const expenses = expensesQuery.data?.items ?? [];

  // Wait for the passport so a car identified by VIN never flashes the default modes.
  const studioCandidate = useModuleFeatures().bmw && car?.name === defaultCarName && !car.spec && !car.plate && !car.photoUrl;
  const showStudioMap = studioCandidate && passport.data?.vin === "";
  const maintenanceItems = maintenanceQuery.data?.items ?? [];
  const { onboardingRole, checklist, showTourPrompt, handleDismissChecklist, handleDismissTour } =
    useGarageOnboarding({
      user, selectedCar, cars,
      summarySnapshot: overviewSummaryQuery.data ?? summaryQuery.data,
      hasJournalEntries: expenses.length > 0,
      hasMaintenance: maintenanceItems.length > 0,
      loading: overviewSummaryQuery.isLoading || maintenanceQuery.isLoading,
    });

  const clearPendingScrollTires = useCallback(() => setPendingScrollTires(false), []);

  const { handleOpenTour, handleOnboardingAction } = useOnboardingActions({
    sheets, selectedCar, handleOpenBank, handleOpenAddExpense, openMaintenanceSheet,
    handleTabChange, setAutoOpenMaintenancePlan, setPendingScrollTires,
  });

  const activeTabMeta = TABS.find((item) => item.id === primaryTab) ?? TABS[0]!;
  const handleAddExpenseClick = () => {
    telegramHaptic("light");
    handleOpenAddExpense("fuel", false, undefined, undefined, "full");
  };
  const handleOpenVoiceClick = () => {
    telegramHaptic("light");
    sheets.handleOpenVoice();
  };

  return (
    <>
      {serviceBookOpen ? (
        <Suspense
          fallback={
            <main style={{ padding: "24px 16px", maxWidth: "820px", margin: "0 auto" }} aria-busy="true">
              <h1 style={{ margin: "0 0 12px" }}>{t("App.serviceBook")}</h1>
              <button type="button" onClick={handleCloseServiceBook}>
                {serviceBookBackLabel}
              </button>
              <p role="status">{t("App.loadingServiceBook")}</p>
            </main>
          }
        >
          <ServiceBook isOffline={!isOnline} inMiniApp={inMiniApp} archived={isArchived}
            backLabel={serviceBookBackLabel} onBack={handleCloseServiceBook} />
        </Suspense>
      ) : null}
      <div
        className="app-stage"
        hidden={serviceBookOpen}
        style={serviceBookOpen ? { display: "none" } : undefined}
      >
      <SheetHost.Provider value={sheetHost}>
      <SheetNotice.Provider value={anySheetOpen && !toast?.onAction && !toast?.success ? toast?.message : undefined}>
      <div className="app-viewport" ref={setViewport} data-recess={anySheetOpen}>
        <div className="app-canvas" data-has-offline={hasConnectionIssue} inert={anySheetOpen}>
          <OfflineQueueBanner
            isOnline={isOnline}
            connectionIssue={hasConnectionIssue}
            onOpenQueue={sheets.handleOpenQueue}
            onRetry={onRetryConnection}
          />
          <AccessBanner />

          <GarageUpdateNotice deferred={inMiniApp || anySheetOpen || !!pausedExpense || hasConnectionIssue || serviceBookOpen} />
          <ToastPill toast={anySheetOpen ? null : toast} />

          <div
            className="app-shell"
            data-mini-app={inMiniApp || undefined}
            data-bottom-nav={useBottomNav || undefined}
          >
            {maintenanceUrgency !== null ? (
              <span id="tab-maintenance-urgency" className="sr-only">
                {overdueCount > 0
                  ? t("App.overdueMaintenanceBadgeCount", { maintenanceBadgeCount: maintenanceBadgeCount })
                  : t("App.dueSoonOrUnresolvedMaintenanceBadgeCount", { maintenanceBadgeCount: maintenanceBadgeCount })}
              </span>
            ) : null}
            <a href="#garage-content" className="skip-content" onClick={event => {
              event.preventDefault();
              scrollRef.current?.focus({ preventScroll: true });
            }}>
              {t("App.skipToContent")}
            </a>
            <WorkspaceSidebar
              user={user}
              car={car}
              selectedCar={selectedCar}
              cars={cars}
              activeCars={activeCars}
              isArchived={isArchived}
              readOnly={readOnly}
              scrolled={scrolled}
              freshId={freshId}
              useBottomNav={useBottomNav}
              useDesktopSidebar={useDesktopSidebar}
              primaryTab={primaryTab}
              maintenanceUrgency={maintenanceUrgency}
              maintenanceBadgeCount={maintenanceBadgeCount}
              tabRefs={tabRefs}
              profileRef={profileRef}
              themePref={themePref}
              onChangeTheme={onChangeTheme}
              onPrimaryTabChange={handlePrimaryTabChange}
              onAddExpense={handleAddExpenseClick}
              onOpenVoice={handleOpenVoiceClick}
              onOpenProfile={handleOpenProfile}
              onSelectCar={onSelectCar}
              onOpenPortfolio={onOpenPortfolio}
              onOpenCarSheet={handleOpenCarSheet}
              openMaintenanceSheet={openMaintenanceSheet}
              switcherRef={switcherRef}
            />

            <main
              ref={scrollRef}
              id="garage-content"
              tabIndex={-1}
              className="app-scroll"
              onScroll={(e) => {
                const isScrolled = e.currentTarget.scrollTop > 12;
                if (isScrolled !== scrolled) {
                  setScrolled(isScrolled);
                }
              }}
            >
              <div className="app-scroll-inner">
                {showLinkError ? <p className="garage-notice" role="status">{t("App.thisCarIsUnavailableInYourGarage")}</p> : null}
                {isArchived ? <p className="garage-notice" role="status">{displayCarName(selectedCar.name)} {t("App.archived2")}</p> : null}
                {activeTabMeta.pageTitle && !showHistory ? (
                  <div className="desktop-page-head">
                    <h2 className="desktop-page-title">{activeTabMeta.pageTitle}</h2>
                  </div>
                ) : null}

                <div
                  key={primaryTab}
                  id={`panel-${primaryTab}`}
                  role="tabpanel"
                  aria-labelledby={`tab-${primaryTab}`}
                  className="tab-panel"
                  data-tab={tab}
                >
                  {primaryTab === "expenses" && !showHistory ? (
                    <div className="mini-seg expense-view-switch" role="group" aria-label={t("App.expenseSections")}>
                      <button type="button" aria-pressed={tab === "journal"} onClick={() => handleTabChange("journal")}>
                        {t("App.transactions")}
                      </button>
                      <button type="button" aria-pressed={tab === "expenses"} onClick={() => handleTabChange("expenses")}>
                        {t("App.analytics")}
                      </button>
                    </div>
                  ) : null}
                  <div key={tab} className="tab-panel-body">
                    <TabFiltersContext.Provider value={filters}>
                    <FreshExpense.Provider value={freshId}>
                      {primaryTab === "overview" ? (
                        car ? (
                          <OverviewTab
                            role={onboardingRole}
                            checklist={checklist}
                            showTourPrompt={showTourPrompt}
                            botUsername={botUsername}
                            onChecklistAction={handleOnboardingAction}
                            onDismissChecklist={handleDismissChecklist}
                            onOpenTour={handleOpenTour}
                            onDismissTour={handleDismissTour}
                            onOpenBank={imports.allowed && (selectedCar.currency ?? "RUB") === "RUB" ? handleOpenBank : undefined}
                            onOwnership={openMaintenanceSheet}
                            isBmw={bmw}
                            showBmwVisuals={bmw || showStudioMap}
                            studioPending={studioCandidate && car.coverSource === "default" && passport.isLoading}
                            car={car}
                            onSetup={manageCar && selectedCar.onboardingPending && !isArchived ? () => {
                              rememberSheetOpener();
                              setOnboarding("setup");
                            } : undefined}
                            summary={overviewSummaryQuery.data}
                            summaryError={overviewSummaryQuery.error}
                            isSummaryLoading={overviewSummaryQuery.isLoading}
                            isOffline={!isOnline}
                            month={overviewMonth}
                            referenceYear={referenceYear}
                            onOpenCarSheet={handleOpenCarSheet}
                            onOpenOdometer={() => handleOpenCarSheet("odometer")}
                            onOpenServiceBook={(opener) => openServiceBook(opener, "car")}
                            onOpenCheatSheet={sheets.handleOpenCheatSheet}
                            onOpenHistory={openHistory}
                            onOpenMaintenance={() => openMaintenanceView("plan")}
                            onOpenIssues={() => openMaintenanceView("issues")}
                            onOpenExpenses={() => {
                              setMonth(overviewMonth);
                              handleTabChange("expenses", true);
                            }}
                            onOpenJournal={() => {
                              setMonth(overviewMonth);
                              setJournalCategory(undefined);
                              handleTabChange("journal", true);
                            }}
                            onQuickWash={() => handleOpenAddExpense("wash", false, undefined, undefined, "wash")}
                            onQuickRefuel={() => handleOpenAddExpense("fuel", false, undefined, undefined, "fuel")}
                            onAddExpense={() => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
                            onEditExpense={handleOpenEditExpense}
                            onManageTemplates={handleOpenTemplatesSheet}
                            templates={journal.templatesQuery.data?.items ?? []}
                            pendingQuickTemplateId={pendingQuickTemplateId}
                            onQuickTemplateTap={handleQuickTemplateTap}
                            onOpenParking={() => {
                              rememberSheetOpener();
                              setParkingOpen(true);
                            }}
                            onOpenTrips={() => openMaintenanceSheet({ kind: "trips" })}
                            maintenanceOverview={maintenanceQuery.data}
                            openIssues={maintenance.issuesQuery.data?.items}
                            maintenanceQuery={maintenanceQuery}
                            issuesQuery={maintenance.issuesQuery}
                            service={serviceControls}
                            onOpenIssue={serviceControls.onOpenIssue}
                            onOpenItem={openMaintenanceItem}
                            onAddItem={(initialKind) => openMaintenanceSheet({ kind: "addItem", initialKind })}
                            onAddSupply={openSupply}
                            onOpenInspections={() => openMaintenanceSheet({ kind: "inspections" })}
                            scrollToTires={pendingScrollTires}
                            onScrollToTiresDone={clearPendingScrollTires}
                            onRetry={onRetryConnection}
                          />
                        ) : carQuery.isError ? (
                          <div className="ios-group">
                            <div className="empty-state">
                              <div className="empty-state-title">
                                {!isOnline ? t("App.garageUnavailableOffline") : t("App.couldNotLoadGarage")}
                              </div>
                              <div className="empty-state-sub">
                                {!isOnline
                                  ? t("App.yourRecordsWillBeAvailableWhenYouReconnect")
                                  : getErrorMessage(carQuery.error)}
                              </div>
                              <button
                                type="button"
                                className="empty-cta"
                                onClick={() => void carQuery.refetch()}
                              >
                                {t("App.retry")}
                              </button>
                            </div>
                          </div>
                        ) : loadingShell
                      ) : (
                        <Suspense fallback={loadingShell}>
                          {tab === "maintenance" ? (
                            <MaintenanceTab
                              car={car}
                              {...serviceControls}
                              notifications={user.notifications}
                              logs={serviceLogsQuery}
                              reminders={isArchived ? null : remindersQuery}
                              pilotBoard={pilotBoard}
                              onOrganize={() => openMaintenanceSheet({ kind: "pilot" })}
                              onOpenOdometer={() => handleOpenCarSheet("odometer")}
                              onAddItem={(initialKind) => openMaintenanceSheet({ kind: "addItem", initialKind })}
                              onComplete={openCompletion}
                              onPostpone={openPostpone}
                              onAddIssue={() => openMaintenanceSheet({ kind: "issue", issue: null })}
                              onOpenInspections={() => openMaintenanceSheet({ kind: "inspections" })}
                              onResolve={openResolve}
                              onOpenServiceBook={(opener) => openServiceBook(opener, "service")}
                              autoOpenPlan={autoOpenMaintenancePlan}
                              passport={passport.data}
                              passportLoaded={passport.isSuccess}
                              onOpenLastOrder={manageCar && !isArchived ? () => openMaintenanceSheet({ kind: "ownership", section: "lastOrder" }) : undefined}
                              onOpenPassport={manageCar && !isArchived ? () => handleOpenCarSheet("passport") : undefined}
                              onNotify={(message) => showToast({ message })}
                            />
                          ) : null}
                          {showHistory ? (
                            <CarHistory
                              carName={displayCarName(car?.name ?? selectedCar.name)}
                              car={car}
                              onBack={closeHistory}
                              onEditExpense={handleOpenEditExpense}
                              onOpenServiceLog={handleOpenServiceLog}
                              onOpenIssue={serviceControls.onOpenIssue}
                              onAddExpense={readOnly ? undefined : () => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
                            />
                          ) : isJournalTabOpen ? (
                            <JournalTab
                              carId={selectedCar.id}
                              onOpenHistory={openHistory}
                              role={onboardingRole}
                              botUsername={botUsername}
                              onOpenReceipt={readOnly || (selectedCar.currency ?? "RUB") !== "RUB" ? undefined : () => openMaintenanceSheet({ kind: "ownership", section: "receipt" })}
                              onOpenBank={imports.allowed && (selectedCar.currency ?? "RUB") === "RUB" ? handleOpenBank : undefined}
                              onOpenLastOrder={!manageCar || isArchived ? undefined : () => openMaintenanceSheet({ kind: "ownership", section: "lastOrder" })}
                              month={month}
                              maxMonth={maxMonth}
                              referenceYear={referenceYear}
                              expenses={expenses}
                              serviceLogs={serviceLogsQuery.data?.items ?? []}
                              serviceLogsLoading={serviceLogsQuery.isLoading}
                              serviceLogsError={serviceLogsQuery.error}
                              summary={summaryQuery.data}
                              isLoading={expensesQuery.isLoading}
                              expensesError={expensesQuery.error}
                              isOffline={!isOnline}
                              selectedCategory={journalCategory}
                              onSelectCategory={setJournalCategory}
                              onChangeMonth={setMonth}
                              onEditExpense={handleOpenEditExpense}
                              onOpenServiceLog={handleOpenServiceLog}
                              onAddExpense={readOnly ? undefined : () => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
                              onRetry={onRetryConnection}
                            />
                          ) : null}

                          {tab === "expenses" ? (
                            <ExpensesTab
                              car={car}
                              role={onboardingRole}
                              onOpenForecast={(forecast) => openMaintenanceSheet({ kind: "ownership", section: "forecast", forecast })}
                              onOpenMaintenanceItem={openMaintenanceItem}
                              onOpenReceipt={readOnly || (selectedCar.currency ?? "RUB") !== "RUB" ? undefined : () => openMaintenanceSheet({ kind: "ownership", section: "receipt" })}
                              onAddExpense={readOnly ? undefined : () => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
                              onOpenLastOrder={!manageCar || isArchived ? undefined : () => openMaintenanceSheet({ kind: "ownership", section: "lastOrder" })}
                              onOpenBank={imports.allowed && (selectedCar.currency ?? "RUB") === "RUB" ? handleOpenBank : undefined}
                              carName={displayCarName(car?.name ?? selectedCar.name)}
                              onOpenWrapped={sheets.handleOpenWrapped}
                              month={month}
                              maxMonth={maxMonth}
                              summary={summaryQuery.data}
                              expenses={expensesQuery.data?.items}
                              expensesError={expensesQuery.error}
                              onEditExpense={handleOpenEditExpense}
                              onSelectCategory={handleInspectCategory}
                              isLoading={summaryQuery.isLoading}
                              summaryError={summaryQuery.error}
                              isOffline={!isOnline}
                              onChangeMonth={setMonth}
                              onRetry={onRetryConnection}
                            />
                          ) : null}
                        </Suspense>
                      )}
                    </FreshExpense.Provider>
                  </TabFiltersContext.Provider>
                  </div>
                </div>
              </div>
            </main>

            {useBottomNav ? (
              <WorkspaceBottomBar
                car={car}
                selectedCar={selectedCar}
                readOnly={readOnly}
                freshId={freshId}
                useBottomNav={useBottomNav}
                primaryTab={primaryTab}
                maintenanceUrgency={maintenanceUrgency}
                maintenanceBadgeCount={maintenanceBadgeCount}
                tabRefs={tabRefs}
                onPrimaryTabChange={handlePrimaryTabChange}
                onAddExpense={handleAddExpenseClick}
                onOpenVoice={handleOpenVoiceClick}
              />
            ) : null}
          </div>
        </div>

        <LazySheet open={parkingOpen} title={t("App.parking")} onClose={closeParking}>
          <ParkingSheet
            car={{ id: selectedCar.id, name: car?.name ?? selectedCar.name, plate: car?.plate ?? "" }}
            archived={isArchived}
            onClose={closeParking}
            tgReadyTick={tgReadyTick}
          />
        </LazySheet>
        <GarageSheets
          sheets={sheets}
          details={details}
          journal={journal}
          maintenance={maintenance}
          expenses={expenseForms}
          forms={maintenanceForms}
          imports={imports}
          handleOnboardingAction={handleOnboardingAction}
          selectedCar={selectedCar}
          multipleCars={activeCars.length > 1}
          isOnline={isOnline}
          allowExpenseHistory={tab !== "overview"}
          renderProfile={renderProfile}
          botUsername={botUsername}
          tgReadyTick={tgReadyTick}
          themePref={themePref}
          installState={installState}
          onChangeTheme={onChangeTheme}
        />
      </div>
      </SheetNotice.Provider>
      </SheetHost.Provider>
    </div>
    </>
  );
}
