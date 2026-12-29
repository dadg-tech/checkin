import type { CarOption, SessionAccess, User } from "@shared/types";
import { lazy, Suspense, useCallback, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { AccessBanner } from "../components/AccessBanner.tsx";
import { OfflineQueueBanner } from "../components/OfflineBanner.tsx";
import { SheetHost } from "../components/SheetHost.ts";
import { GarageUpdateNotice } from "../components/UpdateNotice.tsx";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { useExpenseImports } from "../features/expenses/ImportSheets.tsx";
import { useExpenseForms, type useSessionDrafts } from "../features/expenses/useExpenseForms.ts";
import { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import { useCarDetails } from "../features/garage/useCarDetails.ts";
import { useGarageSheets, type ServiceBookOrigin } from "../features/garage/useGarageSheets.ts";
import { useGarageMaintenance } from "../features/maintenance/useGarageMaintenance.ts";
import { useMaintenanceForms } from "../features/maintenance/useMaintenanceForms.ts";
import { useGarageOnboarding } from "../features/onboarding/useGarageOnboarding.ts";
import { useOnboardingActions } from "../features/onboarding/useOnboardingActions.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import type { GarageDeepLink } from "../lib/garage-link.ts";
import { t } from "../lib/i18n.ts";
import { MotionProvider } from "../lib/motion/MotionProvider.tsx";
import type { PwaInstallState } from "../lib/pwa.ts";
import type { TabId } from "../lib/tab-memory.ts";
import type { ThemePreference } from "../lib/theme.ts";
import {
  WorkspaceProvider,
  type ComposeSource,
  type ServiceTab,
  type ServiceTabRequest,
  type WorkspaceFeatures,
  type WorkspaceNavigation,
} from "../mobile/context.ts";
import type { WorkspaceSession } from "../lib/workspace-session.ts";
import type { ComposeKind } from "../mobile/draft.ts";
import MobileShell from "../mobile/Workspace.tsx";
import { useMileageForecastRefresh } from "../lib/queries/car.ts";
import { loadingShell } from "./GarageEmptyState.tsx";
import { CommandSearch, type PrimaryTabId } from "./WorkspaceChrome.tsx";
import { WorkspaceSheetNotice, WorkspaceToast } from "./WorkspaceNotifications.tsx";
import { WorkspaceServiceBook, WorkspaceSheets, useWorkspaceSheetHost } from "./WorkspaceSheets.tsx";
import { useLaunchLinkEffect } from "./useLaunchLinkEffect.ts";
import { useWorkspaceNavigation } from "./useWorkspaceNavigation.ts";
import { useWorkspaceViewport } from "./useWorkspaceViewport.ts";

const WorkspaceToolsPanel = lazy(() => import("./WorkspaceToolsPanel.tsx").then(m => ({ default: m.WorkspaceToolsPanel })));

export interface WorkspaceSessionProps {
  user: User;
  access?: SessionAccess;
  botUsername?: string;
  profileRef: (button: HTMLButtonElement | null) => void;
  inMiniApp: boolean;
  installState: PwaInstallState;
  tgReadyTick: number;
  isOnline: boolean;
  themePref: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
  onRetryConnection: () => void;
}

interface CarWorkspaceProps extends WorkspaceSessionProps {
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
}

export function CarWorkspace({
  user, access, botUsername, cars, inMiniApp, tgReadyTick, isOnline, themePref, onChangeTheme, onRetryConnection,
  renderProfile, canInvite, installState, selectedCar, activeCars, launchLink, showLinkError, focusAfterSelection,
  onSelectCar, onOpenPortfolio, tab, setTab, profileRef, sessionDrafts,
}: CarWorkspaceProps) {
  const { readOnly, manageCar } = useGarageAccess();
  const { api: carApi } = useCarScope();
  const journal = useExpenseJournal(tab, isOnline);
  const { isJournalTabOpen, setLinkedExpenseId } = journal;
  const primaryTab: PrimaryTabId = tab === "journal" ? "expenses" : tab === "car" ? "overview" : tab;
  const { platform } = useWorkspaceViewport(inMiniApp);
  const scrollRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Partial<Record<PrimaryTabId, HTMLButtonElement | null>>>({});
  const [source, setSource] = useState<ComposeSource | null>(null);
  const [composeKind, setComposeKind] = useState<ComposeKind | null>(null);
  const [garageOpen, setGarageOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const isArchived = selectedCar.archivedAt !== null;
  useMileageForecastRefresh(isOnline && !isArchived);

  const details = useCarDetails({ user, access, cars });
  const { car, carQuery, openCarSheet, closeCarSheet } = details;
  const maintenance = useGarageMaintenance({ tab, isJournalTabOpen, isArchived, car: carQuery.data });
  const { sheetHost, setViewport, openSheetCount, parkingOpen, closeParking, setParkingOpen } = useWorkspaceSheetHost();
  const sheets = useGarageSheets({ details, journal, maintenance, primaryTab, tabRefs, scrollRef, tgReadyTick, hasOpenSheet: openSheetCount > 0 });
  // The record form opens synchronously with its draft, before the input receives focus.
  const anySheetOpen = openSheetCount > 0 || sheets.expenseSheet !== null;
  const { serviceBookOpen, handleOpenServiceBook, setLinkedItemId, setOnboarding, rememberSheetOpener } = sheets;
  const openComposer = useCallback((next: ComposeSource = "text", kind: ComposeKind | null = null) => {
    if (readOnly) return;
    rememberSheetOpener();
    flushSync(() => {
      setComposeKind(kind);
      setSource(next);
    });
  }, [readOnly, rememberSheetOpener]);
  const closeComposer = useCallback(() => {
    setSource(null);
    setComposeKind(null);
  }, []);
  const navigation = useWorkspaceNavigation({ tab, primaryTab, setTab, scrollRef, journal, sheets, anySheetOpen, tgReadyTick });
  const { page, navigate, back, handleTabChange, setAutoOpenMaintenancePlan, setPendingScrollTires } = navigation;

  const openServiceBook = useCallback((opener?: HTMLElement, origin: ServiceBookOrigin = "service") => {
    handleOpenServiceBook(opener ?? scrollRef.current ?? document.body, origin);
  }, [handleOpenServiceBook]);
  const openParking = () => {
    rememberSheetOpener();
    setParkingOpen(true);
  };
  const openSetup = manageCar && selectedCar.onboardingPending && !isArchived ? () => {
    rememberSheetOpener();
    setOnboarding("setup");
  } : undefined;

  const imports = useExpenseImports({ sheets, journal, isArchived, closeCarSheet, handleTabChange,
    onImportedJournal: navigation.openImportedJournal });
  const { handleOpenBank } = imports;
  const openBank = imports.allowed && (selectedCar.currency ?? "RUB") === "RUB" ? handleOpenBank : undefined;

  useLaunchLinkEffect({
    carApi, launchLink, selectedCar, isArchived, manageCar, readOnly, handleTabChange, setLinkedItemId,
    setMaintenanceSheet: maintenance.setMaintenanceSheet, setAutoOpenMaintenancePlan,
    setMonth: journal.setMonth, setBankSession: sheets.setBankSession, setLinkedExpenseId, setOnboarding,
    openCarSheet, openComposer: kind => openComposer("text", kind), setParkingOpen, setPendingScrollTires,
  });

  const expenseForms = useExpenseForms(sheets, journal, sessionDrafts);
  const { showToast, feedback, handleOpenAddExpense, handleSelectTemplate } = expenseForms;
  const notify = (message: string) => showToast({ message });
  const maintenanceForms = useMaintenanceForms({ sheets, maintenance, isOnline, showToast, setLinkedExpenseId });
  const actions = useOnboardingActions({
    sheets, selectedCar, isOnline, handleOpenBank, handleImportCsv: imports.handleImportCsv,
    openServiceBook: () => openServiceBook(undefined, "car"),
    handleOpenAddExpense, openMaintenanceSheet: maintenanceForms.openMaintenanceSheet,
    handleTabChange, setAutoOpenMaintenancePlan, setPendingScrollTires,
  });
  const onboarding = useGarageOnboarding({
    user, selectedCar, cars,
    summarySnapshot: journal.overviewSummaryQuery.data,
    hasJournalEntries: !journal.expensesQuery.isPlaceholderData && (journal.expensesQuery.data?.items.length ?? 0) > 0,
    hasMaintenance: maintenance.maintenanceQuery.data && maintenance.maintenanceQuery.data.items.length > 0,
  });
  const goalActivation = {
    options: onboarding.goalOptions,
    state: onboarding.goalState,
    selected: onboarding.selectedGoal,
    isOnline,
    onSelectGoal: onboarding.handleSelectGoal,
    onSkipGoal: onboarding.handleSkipGoal,
    onResumeGoal: onboarding.handleResumeGoal,
    onToggleUnknownHistory: onboarding.handleToggleUnknownHistory,
  };
  const openCsvImport = imports.allowed && isOnline ? imports.handleImportCsv : undefined;
  const openReceipt = !readOnly && !isArchived && isOnline && (selectedCar.currency ?? "RUB") === "RUB"
    ? () => maintenanceForms.openMaintenanceSheet({ kind: "ownership", section: "receipt" })
    : undefined;
  const openLastOrder = manageCar && !isArchived && isOnline
    ? () => maintenanceForms.openMaintenanceSheet({ kind: "ownership", section: "lastOrder" })
    : undefined;
  const openEstimate = !readOnly && !isArchived && isOnline
    ? () => maintenanceForms.openMaintenanceSheet({ kind: "ownership", section: "estimate" })
    : undefined;

  const [serviceTabRequest, setServiceTabRequest] = useState<ServiceTabRequest | null>(null);
  const selectServiceTab = useCallback((tab: ServiceTab) => {
    setServiceTabRequest((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const workspaceSession: WorkspaceSession | null = car ? {
    platform, car, selectedCar, user, isOnline, inMiniApp, readOnly, manageCar, isArchived,
    themePref, onChangeTheme, openComposer,
  } : null;

  const workspaceNavigation: WorkspaceNavigation | null = car ? {
    page, profileRef, scrollRef, serviceTabRequest, selectServiceTab,
    journalMemory: navigation.journalMemory,
    journalRevision: navigation.journalRevision,
    journalOrigin: navigation.journalOrigin,
    navigate, back,
    openHistory: navigation.openHistory,
    openJournal: navigation.openJournal,
    openTools: navigation.openTools,
    openVehicleView: navigation.openVehicleView,
    openProfile: () => navigate("profile"),
    openGarage: () => setGarageOpen(true),
    openParking,
    openServiceBook: () => openServiceBook(),
    openComposer,
    openExpense: tripId => handleOpenAddExpense("fuel", false, undefined, undefined, "full", tripId),
    openExpenseCategory: category => handleOpenAddExpense(category, false, undefined, undefined, "full"),
    openExpenseTemplate: handleSelectTemplate,
    openSetup, openBank, openCsvImport, openReceipt, openLastOrder, openEstimate,
    openSearch: () => setSearchOpen(true), notify,
  } : null;

  const workspaceFeatures: WorkspaceFeatures | null = car ? {
    journal, expenses: expenseForms, maintenance, forms: maintenanceForms, sheets,
    goalActivation,
    runOnboardingAction: actions.handleOnboardingAction,
  } : null;

  const hasWorkspace = Boolean(workspaceSession && workspaceNavigation && workspaceFeatures);

  const hasConnectionIssue = !isOnline || details.connectionIssue || journal.connectionIssue || maintenance.connectionIssue;
  const vehicleBack = platform === "mobile" && primaryTab === "overview" && navigation.vehicleFirst ? back : undefined;
  const tools = car && navigation.showTools ? (
    <WorkspaceToolsPanel tab={tab} primaryTab={primaryTab} car={car} selectedCar={selectedCar} user={user} botUsername={botUsername}
      isOnline={isOnline} isArchived={isArchived} readOnly={readOnly} manageCar={manageCar} vehicleBack={vehicleBack}
      onOpenBank={openBank} onOpenSetup={openSetup} onOpenParking={openParking} onRetryConnection={onRetryConnection}
      openServiceBook={openServiceBook} notify={notify} navigation={navigation} journal={journal} sheets={sheets}
      maintenance={maintenance} expenseForms={expenseForms} maintenanceForms={maintenanceForms} actions={actions} onboarding={onboarding} />
  ) : null;

  return (
    <>
      {serviceBookOpen && <WorkspaceServiceBook compact={platform === "mobile"} isOffline={!isOnline}
        inMiniApp={inMiniApp} archived={isArchived} origin={sheets.serviceBookOrigin} onBack={sheets.handleCloseServiceBook} />}
      <MotionProvider>
        <div className="app-stage" hidden={serviceBookOpen} style={serviceBookOpen ? { display: "none" } : undefined}>
          <SheetHost.Provider value={sheetHost}>
            <WorkspaceSheetNotice feedback={feedback} sheetOpen={anySheetOpen}>
              <WorkspaceProvider session={workspaceSession} navigation={workspaceNavigation} features={workspaceFeatures}>
                <div className="app-viewport" ref={setViewport} data-recess={anySheetOpen} data-platform={platform}
                  data-layout={platform === "mobile" ? "compact" : "wide"} data-route={navigation.showTools ? "tools" : navigation.routeName}>
                  <div className="app-canvas" data-has-offline={hasConnectionIssue} inert={anySheetOpen}>
                    <OfflineQueueBanner isOnline={isOnline} connectionIssue={hasConnectionIssue}
                      onOpenQueue={sheets.handleOpenQueue} onRetry={onRetryConnection} />
                    {!isArchived && <AccessBanner />}
                    <GarageUpdateNotice deferred={inMiniApp || anySheetOpen || hasConnectionIssue || serviceBookOpen || sessionDrafts[0].size > 0} />
                    <WorkspaceToast feedback={feedback} sheetOpen={anySheetOpen} />
                    {hasWorkspace ? (
                      <Suspense fallback={loadingShell}>
                        <MobileShell sheetOpen={anySheetOpen} tabRefs={tabRefs} renderProfile={renderProfile}
                          cars={cars} onSelectCar={onSelectCar} botUsername={botUsername} canInvite={canInvite}
                          focusAfterSelection={focusAfterSelection} onOpenPortfolio={activeCars.length > 1 ? onOpenPortfolio : undefined}
                          onImportCsv={imports.handleImportCsv} showLinkError={showLinkError} tools={tools} toolsHaveHeader={journal.showHistory || !!vehicleBack}
                          garageOpen={garageOpen} closeGarage={() => setGarageOpen(false)} source={source} composeKind={composeKind} closeComposer={closeComposer} />
                      </Suspense>
                    ) : (
                      <main className="mobile-scroll" id="garage-content" ref={scrollRef} tabIndex={-1}>
                        {carQuery.isError || carQuery.isPaused ? <div className="empty-state">
                          <h1 className="empty-state-title">{!isOnline ? t("App.garageUnavailableOffline") : t("App.couldNotLoadGarage")}</h1>
                          <p className="empty-state-sub">{!isOnline ? t("App.yourRecordsWillBeAvailableWhenYouReconnect") : getErrorMessage(carQuery.error)}</p>
                          <button type="button" className="empty-cta" onClick={() => void carQuery.refetch()}>{t("App.retry")}</button>
                          <button type="button" className="empty-cta" onClick={sheets.handleOpenProfile}>{t("App.profile")}</button>
                        </div> : loadingShell}
                      </main>
                    )}
                  </div>
                  {searchOpen && <CommandSearch close={() => setSearchOpen(false)} />}
                  <WorkspaceSheets parkingOpen={parkingOpen && hasWorkspace} closeParking={closeParking}
                    garage={{
                      sheets, details, journal, maintenance, expenses: expenseForms, forms: maintenanceForms, imports,
                      handleOnboardingAction: actions.handleOnboardingAction, goalActivation, selectedCar, multipleCars: activeCars.length > 1,
                      isOnline, allowExpenseHistory: tab !== "overview", renderProfile, botUsername, tgReadyTick,
                      themePref, installState, onChangeTheme,
                    }} />
                </div>
              </WorkspaceProvider>
            </WorkspaceSheetNotice>
          </SheetHost.Provider>
        </div>
      </MotionProvider>
    </>
  );
}
