import "../styles/hero.css";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  CarIssue,
  CarResponse,
  Expense,
  ExpenseTemplate,
  IssueListResponse,
  MaintenanceItem,
  MaintenanceKind,
  MaintenanceOverviewResponse,
  MonthlySummaryResponse,
} from "@shared/types";
import { useWorkspaceViewport } from "../app/useWorkspaceViewport.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { shouldShowStandaloneGoalActivation, type ActivationChecklistModel, type ChecklistAction, type OnboardingRole } from "../lib/onboarding.ts";
import { useExpensesQuery, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import type { ServiceMapProps } from "./bmw/ServiceMap.tsx";
import { CarHeroCard } from "./CarHeroCard.tsx";
import { HealthIndex } from "./HealthIndex.tsx";
import { Icon } from "../ui/Icon.tsx";
import { OwnershipEntry, type OwnershipAction } from "./ownership/OwnershipEntry.tsx";
import { ActivationChecklist, ActivationGoalPanel, type GoalActivationProps } from "./ProgressiveOnboarding.tsx";
import {
  ActiveParkingBanner, HomeAttentionStrip, nextQuickControls, QuickControlsSection,
  readQuickControls, saveQuickControls, selectHomeAttention, type QuickControl,
} from "../features/garage/overview/OverviewWidgets.tsx";
import {
  RecentTransactionsSection, SuppliesSection, TiresDeferredSection,
  TripEntryButton, VehicleInfoSection,
} from "../features/garage/overview/OverviewRecentSection.tsx";
import { CompactVehicleHeader } from "../features/garage/hero/CompactVehicleHeader.tsx";
import { OverviewMonth } from "../features/garage/overview/OverviewMonth.tsx";
import { OverviewOrderControl, useOverviewOrder } from "../features/garage/overview/OverviewOrder.tsx";
import "../features/garage/overview/OverviewHome.css";

interface OverviewTabProps {
  car: CarResponse;
  role: OnboardingRole;
  checklist: ActivationChecklistModel;
  showTourPrompt: boolean;
  botUsername?: string;
  goalActivation?: Omit<GoalActivationProps, "onAction" | "compact">;
  onChecklistAction: (action: ChecklistAction) => void;
  onDismissChecklist: () => void;
  onOpenTour: () => void;
  onDismissTour: () => void;
  onOpenBank?: () => void;
  onOwnership: (action: OwnershipAction) => void;
  isBmw?: boolean;
  showBmwVisuals?: boolean;
  onVehicleBack?: () => void;
  studioPending: boolean;
  summary: MonthlySummaryResponse | undefined;
  summaryError: unknown;
  isSummaryLoading: boolean;
  onOpenExpenses: () => void;
  onOpenJournal: () => void;
  onOpenMaintenance: () => void;
  onOpenIssues: () => void;
  onSetup?: () => void;
  onQuickWash: () => void;
  isOffline: boolean;
  month: string;
  referenceYear: number;
  onOpenCarSheet: ComponentProps<typeof CarHeroCard>["onOpenCarSheet"];
  onOpenOdometer: () => void;
  onOpenServiceBook: (opener?: HTMLElement) => void;
  onOpenCheatSheet?: () => void;
  onOpenHistory: () => void;
  onQuickRefuel: () => void;
  onAddExpense: () => void;
  onEditExpense: (expense: Expense) => void;
  onManageTemplates: (opener: HTMLButtonElement) => void;
  templates: ExpenseTemplate[];
  pendingQuickTemplateId: number | null;
  onQuickTemplateTap: (template: ExpenseTemplate) => void;
  onOpenTrips: () => void;
  onOpenParking: () => void;
  maintenanceOverview?: MaintenanceOverviewResponse;
  openIssues?: CarIssue[];
  maintenanceQuery: UseQueryResult<MaintenanceOverviewResponse>;
  issuesQuery: UseQueryResult<IssueListResponse>;
  service: Omit<ServiceMapProps, "car" | "garage">;
  onOpenIssue: (issue: CarIssue) => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onAddItem: (kind: MaintenanceKind) => void;
  onAddSupply: () => void;
  onOpenInspections: () => void;
  scrollToTires?: boolean;
  onScrollToTiresDone?: () => void;
  onRetry: () => void;
}

export function OverviewTab({
  car,
  role,
  checklist,
  showTourPrompt,
  botUsername,
  goalActivation,
  onChecklistAction,
  onDismissChecklist,
  onOpenTour,
  onDismissTour,
  onOpenBank,
  onOwnership,
  isBmw = false,
  showBmwVisuals = false,
  onVehicleBack,
  studioPending,
  summary,
  summaryError,
  isSummaryLoading,
  onOpenExpenses,
  onOpenJournal,
  onOpenMaintenance,
  onOpenIssues,
  onSetup,
  onQuickWash,
  isOffline,
  month,
  referenceYear,
  onOpenCarSheet,
  onOpenOdometer,
  onOpenServiceBook,
  onOpenCheatSheet,
  onOpenHistory,
  onQuickRefuel,
  onEditExpense,
  onManageTemplates,
  templates,
  pendingQuickTemplateId,
  onQuickTemplateTap,
  onOpenTrips,
  onOpenParking,
  maintenanceOverview,
  openIssues,
  maintenanceQuery,
  issuesQuery,
  service,
  onOpenIssue,
  onOpenItem,
  onAddItem,
  onAddSupply,
  onOpenInspections,
  scrollToTires = false,
  onScrollToTiresDone,
  onRetry,
}: OverviewTabProps) {
  const { canWriteNonFuel, readOnly: accessReadOnly, userId } = useGarageAccess();
  const { bmw } = useModuleFeatures();
  const { useBottomNav: compact } = useWorkspaceViewport(isTelegramMiniApp());
  const archived = car.archivedAt !== null;
  const readOnly = !canWriteNonFuel || archived;
  const bmwVisuals = bmw && Boolean(isBmw || showBmwVisuals);
  const [quickSelection, setQuickSelection] = useState<QuickControl[]>(readQuickControls);
  const [customizingQuick, setCustomizingQuick] = useState(false);
  const [order, changeOrder] = useOverviewOrder(userId, car.id);

  function toggleQuickControl(id: QuickControl) {
    const next = nextQuickControls(quickSelection, id);
    if (!next) return;
    setQuickSelection(next);
    saveQuickControls(next);
  }

  const monthSummary = summary?.month === month ? summary : undefined;
  // The site and API deploy independently. Older servers return just the total.
  const legacy = Boolean(monthSummary && !monthSummary.recentExpenses && monthSummary.entryCount > 0);
  const fallback = useExpensesQuery(month, legacy);
  const recent = monthSummary?.recentExpenses ?? (legacy && !fallback.isPlaceholderData ? fallback.data?.items : undefined) ?? [];
  const listError = legacy ? fallback.error : summaryError;
  const listLoading = legacy ? fallback.isPending : isSummaryLoading || (!monthSummary && !summaryError);
  const needsSetup = checklist.items.some(item => !item.done && item.action === "setup");
  const needsFirstExpense = checklist.items.some(item => !item.done && item.id === "first_expense");
  const hasNoExpenseHistory = monthSummary && monthSummary.entryCount === 0 &&
    monthSummary.availableMonths.length === 0 && monthSummary.trackingStartedOn === null;
  const firstLaunch = checklist.visible && !readOnly && !isOffline && !summaryError &&
    (needsSetup || (needsFirstExpense && Boolean(hasNoExpenseHistory)));
  const showChecklist = firstLaunch || (checklist.visible &&
    (role === "guest" || (Boolean(monthSummary?.entryCount) && !summaryError)));
  const { data: parking } = useParkingQuery(car.id);
  const { data: trips } = useTripsQuery(true);
  const activeParking = archived ? undefined : parking?.active;
  const trip = archived ? undefined : trips?.items[0];

  const showStandaloneGoal = Boolean(
    goalActivation &&
    !showChecklist &&
    !showTourPrompt &&
    !readOnly &&
    shouldShowStandaloneGoalActivation(goalActivation.state, goalActivation.options.length > 0),
  );
  const checklistCard = (
    <>
      <ActivationChecklist
        carId={car.id}
        checklist={{ ...checklist, visible: showChecklist }}
        showTourPrompt={showTourPrompt}
        botUsername={botUsername}
        goalActivation={goalActivation}
        onAction={onChecklistAction}
        onDismissChecklist={onDismissChecklist}
        onOpenTour={onOpenTour}
        onDismissTour={onDismissTour}
      />
      {showStandaloneGoal && goalActivation && (
        <div className="onboarding-card">
          <ActivationGoalPanel {...goalActivation} onAction={onChecklistAction} />
        </div>
      )}
    </>
  );

  const setup = readOnly || (firstLaunch && !showTourPrompt) ? undefined : onSetup;
  const quickControls = !accessReadOnly && !archived && (readOnly ? (
    <button type="button" className="overview-row" onClick={onQuickRefuel}>
      <Icon name="fuel" size={20} />{t("MoneyData.fuel")}
    </button>
  ) : (
    <QuickControlsSection
      showTemplates={compact || !firstLaunch}
      compact={compact}
      templates={templates}
      pendingQuickTemplateId={pendingQuickTemplateId}
      isOffline={isOffline}
      onQuickTemplateTap={onQuickTemplateTap}
      onManageTemplates={onManageTemplates}
      onQuickRefuel={onQuickRefuel}
      onOwnership={onOwnership}
      onOpenParking={onOpenParking}
      onQuickWash={onQuickWash}
      onOpenCarSheet={onOpenCarSheet}
      quickSelection={quickSelection}
      customizingQuick={customizingQuick}
      onToggleQuickControl={toggleQuickControl}
      onToggleCustomizingQuick={() => setCustomizingQuick(open => !open)}
    />
  ));
  const hero = (
    <div className="vehicle-panel">
      <CarHeroCard
        car={car}
        onBack={onVehicleBack}
        summary={monthSummary}
        summaryError={summaryError}
        month={month}
        maintenance={maintenanceOverview}
        issues={openIssues}
        isBmw={isBmw}
        showBmwVisuals={showBmwVisuals}
        onOpenMaintenanceItem={onOpenItem}
        onOpenIssue={onOpenIssue}
        onOpenOdometer={onOpenOdometer}
        onOpenServiceBook={onOpenServiceBook}
        onOpenCheatSheet={onOpenCheatSheet}
        onOpenCarSheet={onOpenCarSheet}
        onOpenExpenses={onOpenExpenses}
        onSetup={compact ? undefined : setup}
        service={service}
        studioPending={studioPending}
      >
        {!compact && quickControls}
      </CarHeroCard>
    </div>
  );
  const health = (
    <HealthIndex
      maintenance={maintenanceQuery}
      issues={issuesQuery}
      isOffline={isOffline}
      onOpenIssue={onOpenIssue}
      onOpenItem={onOpenItem}
      onAddItem={onAddItem}
      onOpenOdometer={onOpenOdometer}
      onOpenInspections={onOpenInspections}
    />
  );
  const earlyChecklist = firstLaunch && !showTourPrompt;
  const attention = selectHomeAttention(car, maintenanceOverview, openIssues);
  const showTasksFirst = !compact || order === "tasks" || Boolean(attention.highIssue || attention.overdue);
  const attentionSection = (
    <HomeAttentionStrip selection={attention} maintenance={maintenanceOverview}
      isLoading={!isOffline && maintenanceQuery.isLoading} readOnly={readOnly}
      onOpenService={onOpenMaintenance} onOpenIssues={onOpenIssues} onOpenIssue={onOpenIssue} onOpenItem={onOpenItem}
      onAddItem={() => onAddItem("service")} />
  );
  const orderControl = <OverviewOrderControl value={order} onChange={changeOrder} />;

  return (
    <div className="overview-grid overview-home car-tab" data-compact={compact || undefined}>
      {!compact && earlyChecklist && checklistCard}
      {compact && !onVehicleBack ? (
        <CompactVehicleHeader car={car} readOnly={readOnly} onOpenGarage={() => onOpenCarSheet("garage")}
          onOpenOdometer={onOpenOdometer} onOpenServiceBook={onOpenServiceBook} onSetup={setup} />
      ) : hero}

      <div className="overview-col">
        {!compact && !earlyChecklist && checklistCard}
        {(activeParking || trip) && (
          <section className="overview-tools overview-road" aria-label={t("OverviewTab.activeEvents")}>
            {activeParking && <ActiveParkingBanner active={activeParking} onOpen={onOpenParking} />}
            {trip && <TripEntryButton trip={trip} onOpenTrips={onOpenTrips} />}
          </section>
        )}
        {showTasksFirst && attentionSection}
        {compact && earlyChecklist && checklistCard}
        {compact && (
          <OverviewMonth month={month} summary={monthSummary} error={summaryError} isOffline={isOffline}
            onOpenExpenses={onOpenExpenses} onOpenJournal={onOpenJournal} onRetry={onRetry} />
        )}
        {!showTasksFirst && attentionSection}
        {(!compact || recent.length > 0 || legacy) && (
          <RecentTransactionsSection
            recent={recent}
            referenceYear={referenceYear}
            isLoading={listLoading}
            listError={compact && !legacy ? null : listError}
            isOffline={isOffline}
            onOpenJournal={onOpenJournal}
            onEditExpense={onEditExpense}
            onRetry={legacy && !isOffline ? () => void fallback.refetch() : onRetry}
          />
        )}
        {compact && !earlyChecklist && checklistCard}
        {!compact && health}
        <VehicleInfoSection
          bmwVisuals={bmwVisuals}
          hasTrip={Boolean(trip)}
          onOpenHistory={onOpenHistory}
          onOpenServiceBook={onOpenServiceBook}
          onOpenGuide={service.onGuide}
          onOpenTrips={onOpenTrips}
          onOpenParking={compact && !activeParking && !readOnly ? onOpenParking : undefined}
          onOwnership={onOwnership}
        />
        {compact && !readOnly && (
          <button type="button" className="overview-row" aria-haspopup="dialog"
            onClick={event => onManageTemplates(event.currentTarget)}>
            <Icon name="bookmark" size={20} /><strong className="overview-row-copy grid gap-1 min-w-0 wrap-anywhere">{t("OverviewTab.templates")}</strong>
            <Icon name="next" size={16} weight="bold" />
          </button>
        )}
        {compact && !readOnly && (
          <OverviewDisclosure label={t("OverviewTab.quickActions")} icon="checklist">
            {quickControls}
            {orderControl}
            {role === "owner" && (
              <div className="overview-section-links flex flex-wrap">
                <button type="button" className="section-action" aria-haspopup="dialog"
                  onClick={() => onOwnership({ kind: "ownership", section: "lastOrder" })}>{t("OverviewTab.workOrder")}</button>
                {onOpenBank && <button type="button" className="section-action" aria-haspopup="dialog"
                  onClick={onOpenBank}>{t("OverviewTab.statement")}</button>}
              </div>
            )}
          </OverviewDisclosure>
        )}
        {compact && readOnly && (
          <OverviewDisclosure label={t("OverviewTab.homeOrder")} icon="checklist">{orderControl}</OverviewDisclosure>
        )}
        {compact && readOnly && quickControls}
        <OwnershipEntry bmw={bmwVisuals} showCatalogLinks={false} onOpen={onOwnership} />
        {compact && (onVehicleBack ? health :
          <OverviewDisclosure label={t("CarHeroCard.carView")} icon="car">
            {hero}
            {health}
          </OverviewDisclosure>
        )}
        <SuppliesSection isOffline={isOffline} onAddSupply={onAddSupply} onOwnership={onOwnership} />
      </div>

      <TiresDeferredSection car={car} isOffline={isOffline} focusHeading={scrollToTires} onFocused={onScrollToTiresDone} />
    </div>
  );
}

function OverviewDisclosure({ label, icon, children }: { label: string; icon: "checklist" | "car"; children: ReactNode }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="overview-disclosure">
      <button className="overview-row" type="button" aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(open => !open)}>
        <Icon name={icon} size={20} /><strong className="overview-row-copy grid gap-1 min-w-0 wrap-anywhere">{label}</strong><Icon name="next" size={16} weight="bold" />
      </button>
      <div id={id} hidden={!expanded} className="overview-disclosure-body">
        {expanded && children}
      </div>
    </div>
  );
}
