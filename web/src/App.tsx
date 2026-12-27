import { displayCarName } from "./lib/car-name.ts";
import { flushSync } from "react-dom";
import { MobileContext, type ComposeSource, type MobilePage, type MobileWorkspace } from "./mobile/context.ts";
import { mobilePage, routeForPage, scrollKey, workspaceTab, type MobileRoute } from "./mobile/navigation.ts";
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
  useLayoutEffect,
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
import { MotionProvider } from "./lib/motion/MotionProvider.tsx";
import { ToastPill } from "./components/ToastPill.tsx";
import { UserProfile, type ProfileSection } from "./components/UserProfile.tsx";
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
import { syncTelegramBackButton } from "./lib/telegram.ts";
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
import { useExpenseForms, useSessionDrafts } from "./features/expenses/useExpenseForms.ts";
import { useExpenseImports } from "./features/expenses/ImportSheets.tsx";
import { useMaintenanceForms } from "./features/maintenance/useMaintenanceForms.ts";
import { useOnboardingActions } from "./features/onboarding/useOnboardingActions.ts";
import { useWorkspaceViewport } from "./app/useWorkspaceViewport.ts";
import { useLaunchLinkEffect } from "./app/useLaunchLinkEffect.ts";
import type { PrimaryTabId } from "./app/WorkspaceChrome.tsx";
import { GarageEmptyState, loadingShell } from "./app/GarageEmptyState.tsx";
import MobileShell from "./mobile/Workspace.tsx";

const MobileParking = lazy(() => import("./mobile/Parking.tsx"));
const MaintenanceTab = lazy(() => import("./components/MaintenanceTab.tsx").then((m) => ({ default: m.MaintenanceTab })));
const JournalTab = lazy(() => import("./components/JournalTab.tsx").then((m) => ({ default: m.JournalTab })));
const CarHistory = lazy(() => import("./components/CarHistory.tsx"));
const ExpensesTab = lazy(() => import("./components/ExpensesTab.tsx").then((m) => ({ default: m.ExpensesTab })));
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
  billingEnabled: boolean;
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
  const sessionDrafts = useSessionDrafts();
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
  const renderProfile = (onClose?: () => void, section?: ProfileSection) => (
    <UserProfile
      section={section}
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
      billingEnabled={props.billingEnabled}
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
        sessionDrafts={sessionDrafts}
        canInvite={invitationsEnabled && !personalReadOnly && (props.access?.source === "owner" || props.access?.source === "channel")}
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

type CarWorkspaceProps = Omit<GarageWorkspaceProps, "startParam" | "onOpenAdmin" | "invitationsEnabled" | "dadgIdEnabled" | "dadgLinked" | "billingEnabled" | "onLoggedOut"> & {
  cars: CarOption[];
  selectedCar: CarOption;
  sessionDrafts: ReturnType<typeof useSessionDrafts>;
  renderProfile: (onClose: () => void, section?: ProfileSection) => ReactNode;
  canInvite: boolean;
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
  renderProfile, canInvite, installState, selectedCar, activeCars, launchLink, showLinkError, focusAfterSelection,
  onSelectCar, onOpenPortfolio, tab, setTab, profileRef, sessionDrafts,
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
  const { platform } = useWorkspaceViewport(inMiniApp);
  const [autoOpenMaintenancePlan, setAutoOpenMaintenancePlan] = useState(false);
  const [parkingOpen, setParkingOpen] = useState(false);
  const closeParking = useCallback(() => setParkingOpen(false), []);
  const [pendingScrollTires, setPendingScrollTires] = useState(false);

  const scrollRef = useRef<HTMLElement | null>(null);
  const filters = useMemo<Partial<TabFilters>>(() => ({}), []);
  const [routeOverride, setRouteOverride] = useState<MobileRoute | null>(null);
  const [source, setSource] = useState<ComposeSource | null>(null);
  const [garageOpen, setGarageOpen] = useState(false);
  const journalMemory = useMemo<MobileWorkspace["journalMemory"]>(() => ({}), []);
  const [journalRevision, setJournalRevision] = useState(0);
  const route = routeOverride ?? { page: mobilePage(tab) };
  const { page } = route;
  const routeName = page === "more" || page === "road" || page === "market" ? "trips" : page;
  const prepareScroll = useTabScroll(scrollKey(route), scrollRef);
  const tabRefs = useRef<Partial<Record<PrimaryTabId, HTMLButtonElement | null>>>({});
  const isArchived = selectedCar.archivedAt !== null;

  const details = useCarDetails({ user, access, cars });
  const { car, carQuery, connectionIssue: carConnectionIssue, openCarSheet, closeCarSheet } = details;
  const maintenance = useGarageMaintenance({ tab, isJournalTabOpen, isArchived, car: carQuery.data });
  const {
    setMaintenanceSheet, maintenanceQuery, serviceLogsQuery, remindersQuery,
    passport, bmw, pilotBoard, connectionIssue: maintenanceConnectionIssue,
  } = maintenance;
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [openSheetCount, setOpenSheetCount] = useState(0);
  const registerOpenSheet = useCallback(() => {
    setOpenSheetCount((count) => count + 1);
    return () => setOpenSheetCount((count) => count - 1);
  }, []);
  const sheetHost = useMemo(() => ({ viewport, registerOpenSheet }), [viewport, registerOpenSheet]);
  const sheets = useGarageSheets({ details, journal, maintenance, primaryTab, tabRefs, scrollRef, tgReadyTick, hasOpenSheet: openSheetCount > 0 });
  // The record form opens synchronously with its draft, before the input receives focus.
  const anySheetOpen = openSheetCount > 0 || sheets.expenseSheet !== null;
  const {
    serviceBookOpen, serviceBookOrigin, handleOpenServiceBook, handleCloseServiceBook,
    closeHistory, handleOpenProfile, handleOpenCarSheet, handleOpenServiceLog, setLinkedItemId,
    setBankSession, setOnboarding, rememberSheetOpener,
  } = sheets;
  const openServiceBook = useCallback((opener?: HTMLElement, origin: ServiceBookOrigin = "service") => {
    handleOpenServiceBook(opener ?? scrollRef.current ?? document.body, origin);
  }, [handleOpenServiceBook, scrollRef]);
  const serviceBookBackLabel = serviceBookOrigin === "car"
    ? t("ServiceBook.backToCar")
    : t("ServiceBook.backToService");

  const handleTabChange = useCallback((nextTab: TabId, reset = false, destination?: MobileRoute) => {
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
        delete journalMemory.period;
        delete journalMemory.query;
        setJournalRevision(n => n + 1);
      }
      if (normalizedTab === "expenses") delete filters.period;
      if (normalizedTab === "maintenance") delete filters.maintenanceView;
    }
    const next = destination ?? { page: mobilePage(normalizedTab) };
    setRouteOverride(next);
    prepareScroll(scrollKey(next), reset);
    setLinkedItemId(null);
    setLinkedExpenseId(null);
    setTab(normalizedTab);
  }, [filters, journalMemory, prepareScroll, setLinkedExpenseId, setLinkedItemId, setTab, setHistoryOpen]);

  function navigate(next: MobilePage) {
    const destination = routeForPage(next, route);
    handleTabChange(workspaceTab(destination), page === "journal" && next === "expenses", destination);
  }

  const showTools = Boolean(route.tools || showHistory || pendingScrollTires || autoOpenMaintenancePlan);
  const back = () => {
    const previous = route.previous ?? { page: page === "journal" ? "expenses" : page === "road" || page === "market" ? "more" : page };
    setAutoOpenMaintenancePlan(false);
    setPendingScrollTires(false);
    handleTabChange(workspaceTab(previous), false, previous);
    scrollRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (anySheetOpen || sheets.anySheetOpen || showHistory || serviceBookOpen || (!route.previous && !showTools && page !== "journal")) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], [role="menu"]')) return;
      event.preventDefault();
      back();
    };
    window.addEventListener("keydown", closeOnEscape);
    const unsubscribe = syncTelegramBackButton(true, back);
    return () => { unsubscribe(); window.removeEventListener("keydown", closeOnEscape); };
  }, [anySheetOpen, sheets.anySheetOpen, showHistory, serviceBookOpen, routeOverride, showTools, page, tgReadyTick]);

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
    handleTabChange("maintenance", false, { page: "service", tools: "maintenance", previous: { page: "service" } });
  }, [filters, handleTabChange]);

  const imports = useExpenseImports({ sheets, journal, isArchived, closeCarSheet, handleTabChange,
    onImportedJournal: latestMonth => {
      setMonth(latestMonth);
      setJournalCategory(undefined);
      handleTabChange("journal", true, { page: "journal", previous: { page: "expenses" } });
      journalMemory.period = latestMonth;
    },
  });
  const { handleOpenBank } = imports;

  function openJournal(category?: ExpenseCategory) {
    handleTabChange("journal", category !== undefined, routeForPage("journal", route));
    if (category !== undefined) {
      setJournalCategory(category);
      journalMemory.period = month;
    }
  }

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

  const expenseForms = useExpenseForms(sheets, journal, sessionDrafts);
  const {
    toast, freshId, showToast, handleOpenAddExpense, handleOpenEditExpense, handleOpenTemplatesSheet,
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
  const { onboardingRole, checklist, showTourPrompt, handleDismissChecklist, handleDismissTour } =
    useGarageOnboarding({
      user, selectedCar, cars,
      summarySnapshot: overviewSummaryQuery.data,
      hasJournalEntries: !expensesQuery.isPlaceholderData && expenses.length > 0,
      hasMaintenance: maintenanceQuery.data && maintenanceQuery.data.items.length > 0,
    });

  const clearPendingScrollTires = useCallback(() => setPendingScrollTires(false), []);

  const { handleOpenTour, handleOnboardingAction } = useOnboardingActions({
    sheets, selectedCar, handleOpenBank, handleOpenAddExpense, openMaintenanceSheet,
    handleTabChange, setAutoOpenMaintenancePlan, setPendingScrollTires,
  });

  const mobile: MobileWorkspace | null = car ? {
    platform, page, car, selectedCar, user, isOnline, inMiniApp, readOnly, manageCar, isArchived,
    profileRef, journalMemory, journalRevision,
    themePref, onChangeTheme, scrollRef, journal, expenses: expenseForms, maintenance, forms: maintenanceForms, sheets,
    journalOrigin: page === "journal" ? route.previous?.page : undefined,
    navigate, back,
    openJournal, openHistory,
    openTools: tools => handleTabChange(tools, false, { page: mobilePage(tools), tools, previous: route }),
    openVehicleView: (view, zone) => {
      filters.garageView = view;
      filters.garageZone = zone;
      handleTabChange("overview", true, { page: "garage", tools: "overview", vehicleFirst: true, previous: route });
    },
    openProfile: () => navigate("profile"),
    openGarage: () => setGarageOpen(true),
    openParking: () => { rememberSheetOpener(); setParkingOpen(true); },
    openServiceBook: () => openServiceBook(),
    openComposer: (next = "text") => {
      if (readOnly) return;
      rememberSheetOpener();
      flushSync(() => setSource(next));
    },
    openExpense: tripId => handleOpenAddExpense("fuel", false, undefined, undefined, "full", tripId),
    openSetup: manageCar && selectedCar.onboardingPending && !isArchived ? () => {
      rememberSheetOpener();
      setOnboarding("setup");
    } : undefined,
    openBank: imports.allowed && (selectedCar.currency ?? "RUB") === "RUB" ? handleOpenBank : undefined,
    notify: message => showToast({ message }),
  } : null;

  const vehicleBack = platform === "mobile" && primaryTab === "overview" && route.vehicleFirst ? back : undefined;
  const legacyPanel = car && showTools ? (
    <div
      key={primaryTab}
      id={`panel-${primaryTab}`}
      className="tab-panel"
      data-tab={tab}
    >
      <div key={tab} className="tab-panel-body">
        <TabFiltersContext.Provider value={filters}>
        <FreshExpense.Provider value={freshId}>
          {primaryTab === "overview" ? (
              <OverviewTab
                onVehicleBack={vehicleBack}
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
                  expenses={expensesQuery.isPlaceholderData ? undefined : expensesQuery.data?.items}
                  serviceLogs={serviceLogsQuery.data?.items}
                  serviceLogsLoading={serviceLogsQuery.isLoading}
                  serviceLogsError={serviceLogsQuery.error}
                  summary={summaryQuery.data}
                  isLoading={expensesQuery.isLoading || (expensesQuery.isPlaceholderData && isOnline)}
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
                  expenses={expensesQuery.isPlaceholderData ? undefined : expensesQuery.data?.items}
                  expensesError={expensesQuery.error}
                  onEditExpense={handleOpenEditExpense}
                  onSelectCategory={openJournal}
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
  ) : null;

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
          <ServiceBook compact={platform === "mobile"} isOffline={!isOnline} inMiniApp={inMiniApp} archived={isArchived}
            backLabel={serviceBookBackLabel} onBack={handleCloseServiceBook} />
        </Suspense>
      ) : null}
      <MotionProvider>
      <div
        className="app-stage"
        hidden={serviceBookOpen}
        style={serviceBookOpen ? { display: "none" } : undefined}
      >
      <SheetHost.Provider value={sheetHost}>
      <SheetNotice.Provider value={anySheetOpen && !toast?.onAction && !toast?.success ? toast?.message : undefined}>
      <MobileContext.Provider value={mobile}>
      <div className="app-viewport" ref={setViewport} data-recess={anySheetOpen}
        data-platform={platform} data-layout={platform === "mobile" ? "compact" : "wide"} data-route={showTools ? "tools" : routeName}>
        <div className="app-canvas" data-has-offline={hasConnectionIssue} inert={anySheetOpen}>
          <OfflineQueueBanner
            isOnline={isOnline}
            connectionIssue={hasConnectionIssue}
            onOpenQueue={sheets.handleOpenQueue}
            onRetry={onRetryConnection}
          />
          {!isArchived && <AccessBanner />}

          <GarageUpdateNotice deferred={inMiniApp || anySheetOpen || hasConnectionIssue || serviceBookOpen || sessionDrafts[0].size > 0} />
          <ToastPill toast={anySheetOpen ? null : toast} />

          {mobile ? (
            <Suspense fallback={loadingShell}>
              <MobileShell sheetOpen={anySheetOpen} tabRefs={tabRefs} renderProfile={renderProfile}
                cars={cars} onSelectCar={onSelectCar} botUsername={botUsername} canInvite={canInvite}
                focusAfterSelection={focusAfterSelection} onOpenPortfolio={activeCars.length > 1 ? onOpenPortfolio : undefined}
                onImportCsv={imports.handleImportCsv} showLinkError={showLinkError} tools={legacyPanel} toolsHaveHeader={showHistory || !!vehicleBack}
                garageOpen={garageOpen} closeGarage={() => setGarageOpen(false)} source={source} closeComposer={() => setSource(null)} />
            </Suspense>
          ) : (
            <main className="mobile-scroll" id="garage-content" ref={scrollRef} tabIndex={-1}>
              {carQuery.isError || carQuery.isPaused ? <div className="empty-state">
                <h1 className="empty-state-title">{!isOnline ? t("App.garageUnavailableOffline") : t("App.couldNotLoadGarage")}</h1>
                <p className="empty-state-sub">{!isOnline ? t("App.yourRecordsWillBeAvailableWhenYouReconnect") : getErrorMessage(carQuery.error)}</p>
                <button type="button" className="empty-cta" onClick={() => void carQuery.refetch()}>{t("App.retry")}</button>
                <button type="button" className="empty-cta" onClick={handleOpenProfile}>{t("App.profile")}</button>
              </div> : loadingShell}
            </main>
          )}
        </div>

        <LazySheet open={parkingOpen && Boolean(mobile)} title={t("App.parking")} onClose={closeParking}>
          <MobileParking onClose={closeParking} />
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
      </MobileContext.Provider>
      </SheetNotice.Provider>
      </SheetHost.Provider>
    </div>
    </MotionProvider>
    </>
  );
}
