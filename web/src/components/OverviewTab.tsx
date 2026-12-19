import { t } from "../lib/i18n.ts";
import { Fragment, lazy, Suspense, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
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
import { formatParkingCountdown, formatParkingElapsed } from "../lib/parking-sms.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { useGarageFlip } from "./useGarageFlip.ts";
import { CarHeroCard } from "./CarHeroCard.tsx";
import { ExpenseRow } from "./ExpenseRow.tsx";
import { CategoryIcon, Icon, PlusIcon } from "./Icons.tsx";
import { OwnershipEntry, type OwnershipAction } from "./ownership/OwnershipEntry.tsx";
import { ActivationChecklist } from "./ProgressiveOnboarding.tsx";
import { UpcomingMaintenance } from "./UpcomingMaintenance.tsx";
import { QuickTemplateChips } from "./QuickTemplateChips.tsx";

const TireSets = lazy(() => import("./TireSets.tsx").then((m) => ({ default: m.TireSets })));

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

function DeferredSection({ headingId, title, height, children }: {
  headingId: string;
  title: string;
  height: number;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    const element = anchor.current;
    if (ready || !element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setReady(true);
    }, { root: element.closest(".app-scroll"), rootMargin: "160px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready]);

  // Keep the onboarding scroll target mounted even before the section is loaded.
  const placeholder = (
    <section className="section-block deferred-section" aria-labelledby={headingId} aria-busy="true" style={{ minHeight: height }}>
      <h2 className="section-title" id={headingId}>{title}</h2>
      <div className="deferred-content" aria-hidden="true"><span /><span /><span /></div>
    </section>
  );
  return (
    <div ref={anchor} data-section={headingId} tabIndex={ready ? undefined : 0} onFocus={() => setReady(true)}>
      {ready ? <Suspense fallback={placeholder}>{children}</Suspense> : placeholder}
    </div>
  );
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
  service?: ComponentProps<typeof CarHeroCard>["service"];
  isBmw?: boolean;
  showBmwVisuals?: boolean;
  onOpenIssue?: (issue: CarIssue) => void;
  onOpenServiceBook?: (opener?: HTMLElement) => void;
  onOpenCheatSheet?: ComponentProps<typeof CarHeroCard>["onOpenCheatSheet"];
  studioPending: boolean;
  summary: MonthlySummaryResponse | undefined;
  summaryError: unknown;
  isSummaryLoading: boolean;
  onOpenExpenses: () => void;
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
  onOpenHistory: () => void;
  maintenanceOverview?: MaintenanceOverviewResponse;
  openIssues?: CarIssue[];
  upcomingMaintenance: ComponentProps<typeof UpcomingMaintenance>;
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
  service,
  isBmw = false,
  showBmwVisuals = false,
  onOpenIssue,
  onOpenServiceBook,
  onOpenCheatSheet,
  studioPending,
  summary,
  summaryError,
  isSummaryLoading,
  onOpenExpenses,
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
  onOpenHistory,
  maintenanceOverview,
  openIssues,
  upcomingMaintenance,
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
    odometer: <button type="button" className="quick-action-odometer" onClick={upcomingMaintenance.onOpenOdometer}>
      <span className="quick-action-orb"><Icon name="gauge" size={24} /></span>
      {quickControls.odometer}
    </button>,
    symptom: <button type="button" className="quick-action-symptom" aria-haspopup="dialog"
      onClick={() => onOwnership({ kind: "ownership", section: "assistant" })}>
      <span className="quick-action-orb"><Icon name="conversation" size={24} /></span>
      {quickControls.symptom}
    </button>,
  };
  const bmwVisuals = Boolean(isBmw || showBmwVisuals);
  // The site and API deploy independently. Older servers return just the total.
  const legacy = Boolean(summary && !summary.recentExpenses && summary.entryCount > 0);
  const fallback = useExpensesQuery(month, legacy);
  const recent = summary?.recentExpenses ?? (legacy ? fallback.data?.items.slice(0, 5) : undefined) ?? [];
  const listError = legacy ? fallback.error : summaryError;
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

  const grid = useRef<HTMLDivElement>(null);
  useGarageFlip(grid, Boolean(service) && !studioPending);

  return (
    <div className="overview-grid" ref={grid}>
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
          onOpenMaintenanceItem={upcomingMaintenance.onOpenItem}
          onOpenIssue={onOpenIssue}
          onOpenOdometer={upcomingMaintenance.onOpenOdometer}
          onOpenServiceBook={onOpenServiceBook}
          onOpenCheatSheet={onOpenCheatSheet}
          onOpenCarSheet={onOpenCarSheet}
          onOpenExpenses={onOpenExpenses}
          onSetup={onSetup}
          service={service}
          studioPending={studioPending}
        >
          {!readOnly && <>
            <div className="quick-actions" role="group" aria-label={t("OverviewTab.quickActions")}
              style={{ gridTemplateColumns: `repeat(${quickSelection.length}, minmax(0, 1fr))` }}>
              {quickSelection.map(id => <Fragment key={id}>{quickButtons[id]}</Fragment>)}
            </div>
            <QuickTemplateChips
              templates={templates}
              pendingTemplateId={pendingQuickTemplateId}
              disabled={isOffline}
              onQuickSave={onQuickTemplateTap}
              onOpenTemplates={onManageTemplates}
            />
            <button type="button" className="quick-customize" aria-expanded={customizingQuick} aria-controls={quickTrayId}
              onClick={() => setCustomizingQuick(open => !open)}>
              {customizingQuick ? t("OverviewTab.done") : t("OverviewTab.customize")}
            </button>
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
          </>}
        </CarHeroCard>
      </div>

      <div className="overview-col">
        {activeParking && <ActiveParkingBanner active={activeParking} onOpen={onOpenParking} />}
        {trip && <div className="overview-tools">{tripsButton}</div>}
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
        <section className="section-block recent-ops" aria-labelledby="recent-ops-heading">
          <div className="section-head">
            <h2 id="recent-ops-heading" className="section-title">
              {t("OverviewTab.recentTransactions")}
            </h2>
          </div>

          <div className="ios-group">
            {recent.length > 0 ? (
              recent.map((expense) => (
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
                <button type="button" className="empty-cta" onClick={onOpenHistory}>
                  {t("OverviewTab.vehicleHistory")}
                </button>
              </div>
            )}
          </div>
        </section>
        <div className="overview-tools">
          <button type="button" className="guide-entry" onClick={onOpenHistory}>
            <Icon name="history" size={23} />
            <span>{t("OverviewTab.vehicleHistory")}<small>{t("OverviewTab.mileageServiceAndExpensesByYear")}</small></span>
            <Icon name="next" size={16} />
          </button>
        </div>
      </div>

      <div className="overview-col overview-tools">
        <UpcomingMaintenance {...upcomingMaintenance} />
        {onOpenServiceBook && (
          <button type="button" className="guide-entry" onClick={(event) => onOpenServiceBook(event.currentTarget)}>
            <Icon name="document" size={23} />
            <span>{t("OverviewTab.vehicleDetailsAndSale")}<small>{t("OverviewTab.vehicleDetailsAndServiceBook")}</small></span>
            <Icon name="next" size={16} />
          </button>
        )}
        {!trip && tripsButton}
        {bmwVisuals && service && (
          <button type="button" className="guide-entry" aria-haspopup="dialog" onClick={() => service.onGuide()}>
            <Icon name="journal" size={23} />
            <span>{t("OverviewTab.bmwGuide")}<small>{t("OverviewTab.componentsAndCommonIssues")}</small></span>
            <Icon name="next" size={16} />
          </button>
        )}

        <OwnershipEntry bmw={bmwVisuals} onOpen={onOwnership} />
      </div>

      <DeferredSection headingId="tires-heading" title={t("OverviewTab.seasonalTires")} height={230}>
        <TireSets car={car} isOffline={isOffline} />
      </DeferredSection>
    </div>
  );
}
