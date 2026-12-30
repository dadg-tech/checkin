import "../styles/records.css";
import "../styles/secondary.css";
import type { CarOption, CarResponse, User } from "@shared/types";
import { Suspense, lazy } from "react";
import { FreshExpense } from "../components/ExpenseFeedback.ts";
import { OverviewTab } from "../components/OverviewTab.tsx";
import type { ExpenseForms } from "../features/expenses/useExpenseForms.ts";
import type { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import type { GarageSheetsState, ServiceBookOrigin } from "../features/garage/useGarageSheets.ts";
import type { useGarageMaintenance } from "../features/maintenance/useGarageMaintenance.ts";
import type { MaintenanceForms } from "../features/maintenance/useMaintenanceForms.ts";
import type { useGarageOnboarding } from "../features/onboarding/useGarageOnboarding.ts";
import type { useOnboardingActions } from "../features/onboarding/useOnboardingActions.ts";
import { displayCarName } from "../lib/car-name.ts";
import { defaultCarName } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { TabFiltersContext, type TabId } from "../lib/tab-memory.ts";
import { loadingShell } from "./GarageEmptyState.tsx";
import type { PrimaryTabId } from "./WorkspaceChrome.tsx";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation.ts";

const JournalTab = lazy(() => import("../components/JournalTab.tsx").then((m) => ({ default: m.JournalTab })));
const CarHistory = lazy(() => import("../components/CarHistory.tsx"));
const ExpensesTab = lazy(() => import("../components/ExpensesTab.tsx").then((m) => ({ default: m.ExpensesTab })));
const MaintenanceTab = lazy(() => import("../components/MaintenanceTab.tsx").then((m) => ({ default: m.MaintenanceTab })));

interface WorkspaceToolsPanelProps {
  tab: TabId;
  primaryTab: PrimaryTabId;
  car: CarResponse;
  selectedCar: CarOption;
  user: User;
  botUsername?: string;
  isOnline: boolean;
  isArchived: boolean;
  readOnly: boolean;
  canAddExpense: boolean;
  manageCar: boolean;
  vehicleBack?: () => void;
  onOpenBank?: () => void;
  onOpenSetup?: () => void;
  onOpenParking: () => void;
  onRetryConnection: () => void;
  openServiceBook: (opener?: HTMLElement, origin?: ServiceBookOrigin) => void;
  notify: (message: string) => void;
  navigation: Pick<ReturnType<typeof useWorkspaceNavigation>,
    "filters" | "openHistory" | "openJournal" | "openMaintenanceView" | "handleTabChange" | "back" | "journalOrigin" |
    "autoOpenMaintenancePlan" | "pendingScrollTires" | "clearPendingScrollTires" | "openSeasonalTires">;
  journal: ReturnType<typeof useExpenseJournal>;
  sheets: Pick<GarageSheetsState, "handleOpenCarSheet" | "handleOpenCheatSheet" | "handleOpenServiceLog" | "handleOpenWrapped">;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  expenseForms: Pick<ExpenseForms, "freshId" | "handleOpenAddExpense" | "handleOpenEditExpense" | "handleOpenTemplatesSheet" | "pendingQuickTemplateId" | "handleQuickTemplateTap">;
  maintenanceForms: MaintenanceForms;
  actions: ReturnType<typeof useOnboardingActions>;
  onboarding: ReturnType<typeof useGarageOnboarding>;
}

export function WorkspaceToolsPanel({
  tab, primaryTab, car, selectedCar, user, botUsername, isOnline, isArchived, readOnly, canAddExpense, manageCar,
  vehicleBack, onOpenBank, onOpenSetup, onOpenParking, onRetryConnection, openServiceBook, notify,
  navigation, journal, sheets, maintenance, expenseForms, maintenanceForms, actions, onboarding,
}: WorkspaceToolsPanelProps) {
  const { filters, openHistory, openJournal, openMaintenanceView, handleTabChange,
    autoOpenMaintenancePlan, pendingScrollTires, clearPendingScrollTires } = navigation;
  const { month, setMonth, overviewMonth, maxMonth, journalCategory, setJournalCategory, showHistory,
    isJournalTabOpen, expensesQuery, summaryQuery, overviewSummaryQuery } = journal;
  const { handleOpenCarSheet, handleOpenServiceLog } = sheets;
  const { maintenanceQuery, serviceLogsQuery, remindersQuery, passport, bmw, pilotBoard } = maintenance;
  const { freshId, handleOpenAddExpense, handleOpenEditExpense, handleOpenTemplatesSheet,
    pendingQuickTemplateId, handleQuickTemplateTap } = expenseForms;
  const { openMaintenanceSheet, openMaintenanceItem, openCompletion, openPostpone, openResolve, openSupply, serviceControls } = maintenanceForms;
  const { handleOpenTour, handleOnboardingAction } = actions;

  const referenceYear = Number(todayIso().slice(0, 4));

  // Wait for the passport so a car identified by VIN never flashes the default modes.
  const studioCandidate = useModuleFeatures().bmw && car?.name === defaultCarName && !car.spec && !car.plate && !car.photoUrl;
  const showStudioMap = studioCandidate && passport.data?.vin === "";
  const {
    onboardingRole, checklist, showTourPrompt, goalState, goalOptions, selectedGoal,
    handleSelectGoal, handleSkipGoal, handleResumeGoal, handleToggleUnknownHistory,
    handleDismissChecklist, handleDismissTour,
  } = onboarding;
  const goalActivation = {
    options: goalOptions,
    state: goalState,
    selected: selectedGoal,
    isOnline,
    onSelectGoal: handleSelectGoal,
    onSkipGoal: handleSkipGoal,
    onResumeGoal: handleResumeGoal,
    onToggleUnknownHistory: handleToggleUnknownHistory,
  };

  return (
    <div
      key={primaryTab}
      id={`panel-${primaryTab}`}
      className="tab-panel flex flex-col gap-4 min-w-0"
      data-tab={tab}
    >
      <div key={tab} className="tab-panel-body flex flex-col min-w-0">
        <TabFiltersContext.Provider value={filters}>
          <FreshExpense.Provider value={freshId}>
            {primaryTab === "overview" ? (
                <OverviewTab
                  onVehicleBack={vehicleBack}
                  role={onboardingRole}
                  checklist={checklist}
                  showTourPrompt={showTourPrompt}
                  botUsername={botUsername}
                  goalActivation={goalActivation}
                  onChecklistAction={handleOnboardingAction}
                  onDismissChecklist={handleDismissChecklist}
                  onOpenTour={handleOpenTour}
                  onDismissTour={handleDismissTour}
                  onOpenBank={onOpenBank}
                  onOwnership={openMaintenanceSheet}
                  isBmw={bmw}
                  showBmwVisuals={bmw || showStudioMap}
                  studioPending={studioCandidate && car.coverSource === "default" && passport.isLoading}
                  car={car}
                  onSetup={onOpenSetup}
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
                  onOpenParking={onOpenParking}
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
                    onOpenTires={navigation.openSeasonalTires}
                    onAddItem={(initialKind) => openMaintenanceSheet({ kind: "addItem", initialKind })}
                    onComplete={openCompletion}
                    onPostpone={openPostpone}
                    onAddIssue={() => openMaintenanceSheet({ kind: "issue", issue: null })}
                    onOpenInspections={() => openMaintenanceSheet({ kind: "inspections" })}
                    onResolve={openResolve}
                    onOpenServiceBook={(opener) => openServiceBook(opener, "service")}
                    autoOpenPlan={autoOpenMaintenancePlan}
                    defaultUnknownHistory={goalState.unknownHistory}
                    passport={passport.data}
                    passportLoaded={passport.isSuccess}
                    onOpenLastOrder={manageCar && !isArchived ? () => openMaintenanceSheet({ kind: "ownership", section: "lastOrder" }) : undefined}
                    onOpenPassport={manageCar && !isArchived ? () => handleOpenCarSheet("passport") : undefined}
                    onNotify={notify}
                  />
                ) : null}
                {showHistory ? (
                  <CarHistory
                    carName={displayCarName(car.name)}
                    car={car}
                    onBack={navigation.back}
                    fromVehicle={navigation.journalOrigin === "garage"}
                    onEditExpense={handleOpenEditExpense}
                    onOpenServiceLog={handleOpenServiceLog}
                    onOpenIssue={serviceControls.onOpenIssue}
                    onAddExpense={!canAddExpense ? undefined : () => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
                  />
                ) : isJournalTabOpen ? (
                  <JournalTab
                    carId={selectedCar.id}
                    onOpenHistory={openHistory}
                    role={onboardingRole}
                    botUsername={botUsername}
                    onOpenReceipt={readOnly || (selectedCar.currency ?? "RUB") !== "RUB" ? undefined : () => openMaintenanceSheet({ kind: "ownership", section: "receipt" })}
                    onOpenBank={onOpenBank}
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
                    onAddExpense={!canAddExpense ? undefined : () => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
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
                    onAddExpense={!canAddExpense ? undefined : () => handleOpenAddExpense("fuel", false, undefined, undefined, "full")}
                    onOpenLastOrder={!manageCar || isArchived ? undefined : () => openMaintenanceSheet({ kind: "ownership", section: "lastOrder" })}
                    onOpenBank={onOpenBank}
                    carName={displayCarName(car.name)}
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
                    onOpenReportExpense={handleOpenEditExpense}
                    onRetry={onRetryConnection}
                  />
                ) : null}
              </Suspense>
            )}
          </FreshExpense.Provider>
        </TabFiltersContext.Provider>
      </div>
    </div>
  );
}
