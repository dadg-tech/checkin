import { useEffect, useState, type ComponentProps } from "react";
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
import { useGarageAccess } from "../lib/garage-access.tsx";
import type { ActivationChecklistModel, ChecklistAction, OnboardingRole } from "../lib/onboarding.ts";
import { useExpensesQuery, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import type { ServiceMapProps } from "./bmw/ServiceMap.tsx";
import { CarHeroCard } from "./CarHeroCard.tsx";
import { HealthIndex } from "./HealthIndex.tsx";
import { OwnershipEntry, type OwnershipAction } from "./ownership/OwnershipEntry.tsx";
import { ActivationChecklist } from "./ProgressiveOnboarding.tsx";
import {
  ActiveParkingBanner, HomeAttentionStrip, nextQuickControls, QuickControlsSection,
  readQuickControls, saveQuickControls, type QuickControl,
} from "../features/garage/overview/OverviewWidgets.tsx";
import {
  RecentTransactionsSection, SuppliesSection, TiresDeferredSection,
  TripEntryButton, VehicleInfoSection,
} from "../features/garage/overview/OverviewRecentSection.tsx";

interface OverviewTabProps {
  car: CarResponse;
  role: OnboardingRole;
  checklist: ActivationChecklistModel;
  showTourPrompt: boolean;
  botUsername?: string;
  onChecklistAction: (action: ChecklistAction) => void;
  onDismissChecklist: () => void;
  onOpenTour: () => void;
  onDismissTour: () => void;
  onOpenBank?: () => void;
  onOwnership: (action: OwnershipAction) => void;
  isBmw?: boolean;
  showBmwVisuals?: boolean;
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
  onChecklistAction,
  onDismissChecklist,
  onOpenTour,
  onDismissTour,
  onOpenBank,
  onOwnership,
  isBmw = false,
  showBmwVisuals = false,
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
  onAddExpense,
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
  const { readOnly } = useGarageAccess();
  const bmwVisuals = Boolean(isBmw || showBmwVisuals);
  const [quickSelection, setQuickSelection] = useState<QuickControl[]>(readQuickControls);
  const [customizingQuick, setCustomizingQuick] = useState(false);

  function toggleQuickControl(id: QuickControl) {
    const next = nextQuickControls(quickSelection, id);
    if (!next) return;
    setQuickSelection(next);
    saveQuickControls(next);
  }

  useEffect(() => {
    if (!scrollToTires) return;
    const heading = document.getElementById("tires-heading");
    if (!heading) return;
    heading.scrollIntoView({ block: "start" });
    onScrollToTiresDone?.();
  }, [scrollToTires, onScrollToTiresDone]);

  // The site and API deploy independently. Older servers return just the total.
  const legacy = Boolean(summary && !summary.recentExpenses && summary.entryCount > 0);
  const fallback = useExpensesQuery(month, legacy);
  const recent = summary?.recentExpenses ?? (legacy ? fallback.data?.items.slice(0, 5) : undefined) ?? [];
  const listError = legacy ? fallback.error : summaryError;
  const firstLaunchOnboarding = checklist.visible && checklist.role === "owner" && recent.length === 0;
  const activeParking = useParkingQuery(car.id).data?.active;
  const trip = useTripsQuery(true).data?.items[0];

  const checklistCard = (
    <ActivationChecklist
      carId={car.id}
      checklist={checklist}
      showTourPrompt={showTourPrompt}
      botUsername={botUsername}
      onAction={onChecklistAction}
      onDismissChecklist={onDismissChecklist}
      onOpenTour={onOpenTour}
      onDismissTour={onDismissTour}
    />
  );

  return (
    <div className="overview-grid overview-home car-tab">
      {firstLaunchOnboarding && checklistCard}
      <div className="vehicle-panel">
        <CarHeroCard
          car={car}
          summary={summary}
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
          onSetup={checklist.visible ? undefined : onSetup}
          service={service}
          studioPending={studioPending}
          homeMode={false}
        >
          {!readOnly && (
            <QuickControlsSection
              showTemplates={!firstLaunchOnboarding}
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
          )}
        </CarHeroCard>
      </div>

      <div className="overview-col">
        {!firstLaunchOnboarding && checklistCard}
        {!firstLaunchOnboarding && (
          <HomeAttentionStrip maintenance={maintenanceOverview} issues={openIssues}
            onOpenService={onOpenMaintenance} onOpenIssues={onOpenIssues} />
        )}
        {activeParking && <ActiveParkingBanner active={activeParking} onOpen={onOpenParking} />}
        {trip && <div className="overview-tools"><TripEntryButton trip={trip} onOpenTrips={onOpenTrips} /></div>}
        {!firstLaunchOnboarding && (
          <RecentTransactionsSection
            recent={recent}
            referenceYear={referenceYear}
            role={role}
            isLoading={isSummaryLoading || (legacy && fallback.isLoading)}
            listError={listError}
            isOffline={isOffline}
            onOpenJournal={onOpenJournal}
            onEditExpense={onEditExpense}
            onRetry={onRetry}
            onOwnership={onOwnership}
            onOpenBank={onOpenBank}
            onAddExpense={onAddExpense}
          />
        )}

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
        <VehicleInfoSection
          bmwVisuals={bmwVisuals}
          hasTrip={Boolean(trip)}
          onOpenHistory={onOpenHistory}
          onOpenServiceBook={onOpenServiceBook}
          onOpenGuide={service.onGuide}
          onOpenTrips={onOpenTrips}
          onOwnership={onOwnership}
        />
        <SuppliesSection isOffline={isOffline} onAddSupply={onAddSupply} onOwnership={onOwnership} />
        <OwnershipEntry bmw={bmwVisuals} showCatalogLinks={false} onOpen={onOwnership} />
      </div>

      <TiresDeferredSection car={car} isOffline={isOffline} />
    </div>
  );
}
