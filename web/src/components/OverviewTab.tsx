import { t } from "../lib/i18n.ts";
import { Fragment, useId, useState, type ComponentProps, type ReactNode } from "react";
import type {
  CarIssue,
  CarResponse,
  Expense,
  ExpenseTemplate,
  MaintenanceOverviewResponse,
  MonthlySummaryResponse,
  ParkingSession,
} from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import type { ActivationChecklistModel, ChecklistAction, OnboardingRole } from "../lib/onboarding.ts";
import { useExpensesQuery, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import { formatOdometerKm, formatWrappableKopecks } from "../lib/money.ts";
import { getErrorMessage } from "../lib/api.ts";
import { formatMaintenanceRemaining } from "../lib/maintenance-format.ts";
import { formatParkingCountdown, formatParkingElapsed } from "../lib/parking-sms.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { CarHeroCard } from "./CarHeroCard.tsx";
import { ExpenseRow } from "./ExpenseRow.tsx";
import { CategoryIcon, ChevronRightIcon, Icon, PlusIcon, SlidersIcon } from "./Icons.tsx";
import type { OwnershipAction } from "./ownership/OwnershipEntry.tsx";
import { ActivationChecklist } from "./ProgressiveOnboarding.tsx";
import { QuickTemplateChips } from "./QuickTemplateChips.tsx";
import { SEVERITY_LABELS } from "./MaintenanceRows.tsx";

const quickControls = {
  fuel: t("OverviewTab.fillUp"),
  receipt: t("OverviewTab.receiptJob"),
  parking: t("OverviewTab.parking"),
  wash: t("OverviewTab.carWash"),
  templates: t("OverviewTab.templates"),
  odometer: t("OverviewTab.mileage"),
  symptom: t("OverviewTab.assistant"),
} as const;
type QuickControl = keyof typeof quickControls;
const quickControlIds = Object.keys(quickControls) as QuickControl[];
const defaultQuickControls: QuickControl[] = ["fuel", "receipt", "parking", "wash", "templates"];
const quickControlsKey = "checkin.quick-controls.v1";

function readQuickControls(): QuickControl[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(quickControlsKey) ?? "null");
    if (Array.isArray(saved)) {
      const selection = quickControlIds.filter(id => saved.includes(id));
      if (selection.length >= 3 && selection.length <= 5) return selection;
    }
  } catch {
    // Storage may be unavailable in the WebView.
  }
  return defaultQuickControls;
}

function ActiveParkingBanner({ active, onOpen }: { active: ParkingSession; onOpen: () => void }) {
  const now = useParkingClock();
  const timer = active.expiresAt ? formatParkingCountdown(active.expiresAt, now) : null;
  const timeLabel = timer ? timer.isExpired ? t("OverviewTab.timerExpired") : t("OverviewTab.timeLeftLabel", { label: timer.label })
    : t("OverviewTab.parkedForFormatParkingElapsed", { formatParkingElapsed: formatParkingElapsed(active.startedAt, now) });
  const spot = active.spotNote || (active.zoneCode && t("OverviewTab.zoneZoneCode", { zoneCode: active.zoneCode }));
  return <div className="overview-tools">
    <button type="button" className="guide-entry parking-entry" aria-haspopup="dialog" onClick={onOpen}
      data-tone={timer?.isExpired ? "expired" : timer?.isWarning ? "warning" : undefined}>
      <CategoryIcon category="parking" size={24} />
      <span>{t("OverviewTab.parking")}<small className="tnum">{[spot, timeLabel].filter(Boolean).join(" · ")}</small></span>
      <Icon name="next" size={16} />
    </button>
  </div>;
}

function HomeAttentionStrip({ maintenance, issues, onOpenService, onOpenIssues }: {
  maintenance: MaintenanceOverviewResponse | undefined;
  issues: CarIssue[] | undefined;
  onOpenService: () => void;
  onOpenIssues: () => void;
}) {
  if (!maintenance) return null;
  const items = maintenance.items;
  const openIssue = issues?.find((issue) => issue.status === "open");
  const overdue = items.find((item) => item.status === "overdue");
  const dueSoon = items.find((item) => item.status === "due_soon");
  const next = items.find((item) => item.status === "ok" && (item.kmRemaining !== null || item.daysRemaining !== null))
    ?? items.find((item) => item.kmRemaining !== null || item.daysRemaining !== null);

  if (!overdue && !openIssue && !dueSoon && !next) {
    return (
      <section className="home-attention" aria-label={t("OverviewTab.attentionLabel")}>
        <button type="button" className="home-attention-card" data-tone="good" onClick={onOpenService}>
          <span className="home-attention-icon" aria-hidden="true"><Icon name="check" size={18} /></span>
          <span className="home-attention-single">{t("OverviewTab.allGoodLine")}</span>
          <ChevronRightIcon size={15} />
        </button>
      </section>
    );
  }

  let tone: "overdue" | "warn" | "calm" = "calm";
  let kicker = "";
  let title = "";
  let meta = "";
  let icon: "alert" | "gauge" = "gauge";
  let onOpen = onOpenService;
  if (overdue) {
    tone = "overdue";
    kicker = t("OverviewTab.attentionOverdue");
    title = overdue.title;
    meta = formatMaintenanceRemaining(overdue);
    icon = "alert";
  } else if (openIssue) {
    tone = "warn";
    kicker = t("OverviewTab.attentionIssue");
    title = openIssue.title;
    meta = SEVERITY_LABELS[openIssue.severity];
    icon = "alert";
    onOpen = onOpenIssues;
  } else if (dueSoon) {
    tone = "warn";
    kicker = t("OverviewTab.attentionSoon");
    title = dueSoon.title;
    meta = formatMaintenanceRemaining(dueSoon);
  } else if (next) {
    kicker = t("OverviewTab.attentionNext");
    title = next.title;
    meta = formatMaintenanceRemaining(next);
  }

  return (
    <section className="home-attention" aria-label={t("OverviewTab.attentionLabel")}>
      <button type="button" className="home-attention-card" data-tone={tone} onClick={onOpen}>
        <span className="home-attention-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
        <span className="home-attention-copy">
          <span className="home-attention-kicker">{kicker}</span>
          <strong>{title}</strong>
          {meta && <small>{meta}</small>}
        </span>
        <ChevronRightIcon size={15} />
      </button>
    </section>
  );
}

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
  onOpenCarTab: () => void;
  onOpenMaintenance: () => void;
  onOpenIssues: () => void;
  onSetup?: () => void;
  onQuickWash: () => void;
  isOffline: boolean;
  month: string;
  referenceYear: number;
  onOpenCarSheet: ComponentProps<typeof CarHeroCard>["onOpenCarSheet"];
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
  onOpenCarTab,
  onOpenMaintenance,
  onOpenIssues,
  onSetup,
  onQuickWash,
  isOffline,
  month,
  referenceYear,
  onOpenCarSheet,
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
  onRetry,
}: OverviewTabProps) {
  const { readOnly } = useGarageAccess();
  const [quickSelection, setQuickSelection] = useState(readQuickControls);
  const [customizingQuick, setCustomizingQuick] = useState(false);
  const quickTrayId = useId();

  function toggleQuickControl(id: QuickControl) {
    const selected = quickSelection.includes(id);
    if (selected ? quickSelection.length === 3 : quickSelection.length === 5) return;
    const next = quickControlIds.filter(control => control === id ? !selected : quickSelection.includes(control));
    setQuickSelection(next);
    try {
      localStorage.setItem(quickControlsKey, JSON.stringify(next));
    } catch {
      // Keep the selection in memory even when storage is unavailable.
    }
  }

  const quickButtons: Record<QuickControl, ReactNode> = {
    fuel: <button type="button" onClick={onQuickRefuel} data-category="fuel">
      <span className="quick-action-orb"><CategoryIcon category="fuel" size={24} /></span>
      {quickControls.fuel}
    </button>,
    receipt: <button type="button" data-category="service" aria-haspopup="dialog"
      onClick={() => onOwnership({ kind: "ownership", section: "receipt" })}>
      <span className="quick-action-orb"><Icon name="receipt" size={24} /></span>
      <span>{quickControls.receipt}</span>
    </button>,
    parking: <button type="button" onClick={onOpenParking} data-category="parking" aria-haspopup="dialog">
      <span className="quick-action-orb"><CategoryIcon category="parking" size={24} /></span>
      {quickControls.parking}
    </button>,
    wash: <button type="button" onClick={onQuickWash} data-category="wash">
      <span className="quick-action-orb"><CategoryIcon category="wash" size={24} /></span>
      {quickControls.wash}
    </button>,
    templates: <button type="button" className="quick-action-templates" onClick={event => onManageTemplates(event.currentTarget)}>
      <span className="quick-action-orb"><Icon name="bookmark" size={24} /></span>
      {quickControls.templates}
    </button>,
    odometer: <button type="button" className="quick-action-odometer" onClick={() => onOpenCarSheet("odometer")}>
      <span className="quick-action-orb"><Icon name="gauge" size={24} /></span>
      {quickControls.odometer}
    </button>,
    symptom: <button type="button" className="quick-action-symptom" aria-haspopup="dialog"
      onClick={() => onOwnership({ kind: "ownership", section: "assistant" })}>
      <span className="quick-action-orb"><Icon name="conversation" size={24} /></span>
      {quickControls.symptom}
    </button>,
  };
  // The site and API deploy independently. Older servers return just the total.
  const legacy = Boolean(summary && !summary.recentExpenses && summary.entryCount > 0);
  const fallback = useExpensesQuery(month, legacy);
  const recent = summary?.recentExpenses ?? (legacy ? fallback.data?.items.slice(0, 5) : undefined) ?? [];
  const listError = legacy ? fallback.error : summaryError;
  const firstLaunchOnboarding = checklist.visible && checklist.role === "owner" && recent.length === 0;
  const activeParking = useParkingQuery(car.id).data?.active;
  const trip = useTripsQuery(true).data?.items[0];
  const tripsButton = (
    <button key="trips" type="button" className="guide-entry trip-entry" data-active={!!trip}
      aria-haspopup="dialog" onClick={onOpenTrips}>
      <Icon name="route" />
      <span>
        {t("OverviewTab.tripMode")}
        <small className="tnum">{trip
          ? `${t("OverviewTab.onTheRoad")} · ${trip.name} · ${formatOdometerKm(trip.distanceKm)} · ${formatWrappableKopecks(trip.totalKopecks)}`
          : t("OverviewTab.mileageAndTripExpenses")}</small>
      </span>
      <Icon name="next" size={16} />
    </button>
  );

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
    <div className="overview-grid overview-home">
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
          onOpenCarSheet={onOpenCarSheet}
          onOpenExpenses={onOpenExpenses}
          onSetup={checklist.visible ? undefined : onSetup}
          studioPending={studioPending}
          homeMode
          onOpenCarTab={onOpenCarTab}
        >
          {!readOnly && <>
            <div className="quick-actions-row">
              <div className="quick-actions" role="group" aria-label={t("OverviewTab.quickActions")}
                style={{ gridTemplateColumns: `repeat(${quickSelection.length}, minmax(0, 1fr))` }}>
                {quickSelection.map(id => <Fragment key={id}>{quickButtons[id]}</Fragment>)}
              </div>
              {!firstLaunchOnboarding && (
                <button type="button" className="quick-edit-btn" aria-label={t("OverviewTab.customize")}
                  title={t("OverviewTab.customize")} aria-expanded={customizingQuick} aria-controls={quickTrayId}
                  onClick={() => setCustomizingQuick(open => !open)}>
                  <SlidersIcon size={16} />
                </button>
              )}
            </div>
            {!firstLaunchOnboarding && (
              <>
                <QuickTemplateChips
                  templates={templates}
                  pendingTemplateId={pendingQuickTemplateId}
                  disabled={isOffline}
                  onQuickSave={onQuickTemplateTap}
                  onOpenTemplates={onManageTemplates}
                />
                <div className="quick-chip-tray" id={quickTrayId} hidden={!customizingQuick}
                  role="group" aria-label={t("OverviewTab.choose3To5QuickActions")}>
                  <p>{t("OverviewTab.choose3To5Actions")}</p>
                  {quickControlIds.map(id => {
                    const selected = quickSelection.includes(id);
                    return (
                      <button key={id} type="button" aria-pressed={selected}
                        aria-disabled={selected ? quickSelection.length === 3 : quickSelection.length === 5}
                        onClick={() => toggleQuickControl(id)}>
                        {quickControls[id]}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </>}
        </CarHeroCard>
      </div>

      <div className="overview-col">
        {!firstLaunchOnboarding && checklistCard}
        {!firstLaunchOnboarding && (
          <HomeAttentionStrip maintenance={maintenanceOverview} issues={openIssues}
            onOpenService={onOpenMaintenance} onOpenIssues={onOpenIssues} />
        )}
        {activeParking && <ActiveParkingBanner active={activeParking} onOpen={onOpenParking} />}
        {trip && <div className="overview-tools">{tripsButton}</div>}
        {!firstLaunchOnboarding && (
          <section className="section-block recent-ops" aria-labelledby="recent-ops-heading">
          <div className="section-head">
            <h2 id="recent-ops-heading" className="section-title">
              {t("OverviewTab.recentTransactions")}
            </h2>
            {recent.length > 0 && (
              <button type="button" className="section-action" onClick={onOpenJournal}>
                {t("OverviewTab.allTransactions")}
              </button>
            )}
          </div>

          <div className="ios-group">
            {recent.length > 0 ? (
              recent.slice(0, 3).map((expense) => (
                <ExpenseRow
                  key={expense.id}
                  expense={expense}
                  referenceYear={referenceYear}
                  onSelect={onEditExpense}
                />
              ))
            ) : isSummaryLoading || (legacy && fallback.isLoading) ? (
              <div className="empty-state">
                <div className="empty-state-sub" role="status">{t("OverviewTab.loadingTransactions")}</div>
              </div>
            ) : listError ? (
              <div className="empty-state">
                <div className="empty-state-title">
                  {isOffline ? t("OverviewTab.recordsUnavailableOffline") : t("OverviewTab.couldNotLoadTransactions")}
                </div>
                <div className="empty-state-sub">
                  {isOffline
                    ? t("OverviewTab.yourRecordsWillAppearWhenYouReconnect")
                    : getErrorMessage(listError)}
                </div>
                <button type="button" className="empty-cta" onClick={onRetry}>
                  {t("OverviewTab.retry")}
                </button>
              </div>
            ) : role === "owner" ? (
              <div className="empty-state">
                <div className="empty-state-title">{t("OverviewTab.addYourFirstRecord")}</div>
                <div className="empty-state-sub">
                  {t("OverviewTab.takeAReceiptPhotoOrUploadAWork")}
                </div>
                <div className="empty-actions">
                  <button
                    type="button"
                    className="empty-cta"
                    onClick={() => onOwnership({ kind: "ownership", section: "receipt" })}
                  >
                    {t("OverviewTab.receiptPhoto")}
                  </button>
                  <button
                    type="button"
                    className="empty-cta secondary"
                    onClick={() => onOwnership({ kind: "ownership", section: "lastOrder" })}
                  >
                    {t("OverviewTab.workOrder")}
                  </button>
                  {onOpenBank && (
                    <button type="button" className="empty-cta secondary" onClick={onOpenBank}>
                      {t("OverviewTab.statement")}
                    </button>
                  )}
                  <button type="button" className="empty-cta secondary" onClick={onAddExpense}>
                    <PlusIcon size={14} /> {t("OverviewTab.manual")}
                  </button>
                </div>
              </div>
            ) : role === "editor" ? (
              <div className="empty-state">
                <div className="empty-state-title">{t("OverviewTab.noRecordsYetThisMonth")}</div>
                <div className="empty-state-sub">{t("OverviewTab.youCanOnlyEditYourOwnRecords")}</div>
                <div className="empty-actions">
                  <button
                    type="button"
                    className="empty-cta"
                    onClick={() => onOwnership({ kind: "ownership", section: "receipt" })}
                  >
                    {t("OverviewTab.receiptPhoto")}
                  </button>
                  <button type="button" className="empty-cta secondary" onClick={onAddExpense}>
                    <PlusIcon size={14} /> {t("OverviewTab.manual")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="empty-state">
                <div className="empty-state-title">{t("OverviewTab.noRecordsThisMonth")}</div>
                <div className="empty-state-sub">
                  {t("OverviewTab.viewHistoryServiceBookAndMaintenancePlanIn")}
                </div>
                <button type="button" className="empty-cta" onClick={onOpenCarTab}>
                  {t("OverviewTab.openCar")}
                </button>
              </div>
            )}
          </div>
        </section>
        )}
      </div>
    </div>
  );
}
