import { t } from "../../../lib/i18n.ts";
import {
  Fragment, useId,
  type ComponentProps, type ReactNode,
} from "react";
import type {
  CarIssue,
  ExpenseTemplate,
  CarResponse,
  MaintenanceItem,
  MaintenanceOverviewResponse,
  ParkingSession,
} from "@shared/types";
import { localStorageOrNull } from "../../../lib/runtime-guards.ts";
import type { OwnershipAction } from "../../../components/ownership/OwnershipEntry.tsx";
import { daysSinceIsoDate, formatDateRu } from "../../../lib/date.ts";
import { formatOdometerKm } from "../../../lib/money.ts";
import { formatMaintenanceRemaining } from "../../../lib/maintenance-format.ts";
import { formatParkingCountdown, formatParkingElapsed } from "../../../lib/parking-sms.ts";
import { useParkingClock } from "../../../lib/use-parking-clock.ts";
import type { CarHeroCard } from "../../../components/CarHeroCard.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { QuickTemplateChips } from "../../../components/QuickTemplateChips.tsx";
import { SEVERITY_LABELS } from "../../../components/MaintenanceRows.tsx";

const quickOrb = "quick-action-orb grid aspect-square place-items-center rounded-full";

export const quickControls = {
  fuel: t("OverviewTab.fillUp"),
  receipt: t("OverviewTab.receiptJob"),
  parking: t("OverviewTab.parking"),
  wash: t("OverviewTab.carWash"),
  templates: t("OverviewTab.templates"),
  odometer: t("OverviewTab.mileage"),
  symptom: t("OverviewTab.assistant"),
} as const;
export type QuickControl = keyof typeof quickControls;
const quickControlIds = Object.keys(quickControls) as QuickControl[];
const defaultQuickControls: QuickControl[] = ["fuel", "receipt", "parking", "wash", "templates"];
const quickControlsKey = "checkin.quick-controls.v1";

export function readQuickControls(): QuickControl[] {
  try {
    const saved: unknown = JSON.parse(localStorageOrNull()?.getItem(quickControlsKey) ?? "null");
    if (Array.isArray(saved)) {
      const selection = quickControlIds.filter(id => saved.includes(id));
      if (selection.length >= 3 && selection.length <= 5) return selection;
    }
  } catch {
    // Storage may be unavailable in the WebView.
  }
  return defaultQuickControls;
}

export function ActiveParkingBanner({ active, onOpen }: { active: ParkingSession; onOpen: () => void }) {
  const now = useParkingClock();
  const timer = active.expiresAt ? formatParkingCountdown(active.expiresAt, now) : null;
  const timeLabel = timer ? timer.isExpired ? t("OverviewTab.timerExpired") : t("OverviewTab.timeLeftLabel", { label: timer.label })
    : t("OverviewTab.parkedForFormatParkingElapsed", { formatParkingElapsed: formatParkingElapsed(active.startedAt, now) });
  const spot = active.spotNote || (active.zoneCode && t("OverviewTab.zoneZoneCode", { zoneCode: active.zoneCode }));
  const warning = timer && timer.remainingMs <= active.warnMinutes * 60_000;
  return (
    <button type="button" className="guide-entry parking-entry" aria-haspopup="dialog" onClick={onOpen}
      data-tone={timer?.isExpired ? "expired" : warning ? "warning" : undefined}>
      <Icon name="parking" size={22} />
      <span>{t("OverviewTab.parking")}
        {spot && <small dir="auto">{spot}</small>}
        <small className="tnum" aria-live="off">{timeLabel}</small>
      </span>
      <Icon name="next" size={16} weight="bold" />
    </button>
  );
}

function itemStatus(item: MaintenanceItem, hasReading: boolean, stale: boolean): MaintenanceItem["status"] {
  if (!stale || item.dueOdometerKm === null) return item.status;
  // An already reached mileage limit still matters, but an old reading cannot predict what's due next.
  const knownKmRemaining = hasReading ? item.kmRemaining : null;
  if ((knownKmRemaining !== null && knownKmRemaining < 0) || (item.daysRemaining !== null && item.daysRemaining < 0)) return "overdue";
  return knownKmRemaining === 0 || (item.daysRemaining !== null && item.daysRemaining <= item.remindDaysBefore) ? "due_soon" : "ok";
}

export function selectHomeAttention(car: CarResponse, maintenance: MaintenanceOverviewResponse | undefined, issues: CarIssue[] | undefined) {
  const age = daysSinceIsoDate(car.odometerUpdatedAt);
  const hasReading = car.odometerKm > 0;
  const stale = !hasReading || age === null || age < 0 || age >= 30;
  const highIssue = issues?.find(issue => issue.status === "open" && issue.severity === "high");
  let overdue: MaintenanceItem | undefined;
  let soon: MaintenanceItem | undefined;
  let next: MaintenanceItem | undefined;
  for (const item of maintenance?.items ?? []) {
    if (highIssue?.maintenanceItemId === item.id) continue;
    const status = itemStatus(item, hasReading, stale);
    if (status === "overdue") overdue ??= item;
    else if (status === "due_soon") soon ??= item;
    else if (item.dueDate !== null || item.dueOdometerKm !== null) next ??= item;
  }
  const issue = highIssue ?? (!overdue ? issues?.find(issue => issue.status === "open") : undefined);
  const task = issue ? (highIssue ? overdue : undefined) : overdue ?? soon ?? next;
  return { issue, highIssue, task, overdue, soon, stale };
}

export function HomeAttentionStrip({ selection, maintenance, isLoading, readOnly, onOpenService, onOpenIssues, onOpenItem, onOpenIssue, onAddItem }: {
  selection: ReturnType<typeof selectHomeAttention>;
  maintenance: MaintenanceOverviewResponse | undefined;
  isLoading: boolean;
  readOnly: boolean;
  onOpenService: () => void;
  onOpenIssues: () => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onOpenIssue: (issue: CarIssue) => void;
  onAddItem: () => void;
}) {
  const { issue, highIssue, task, overdue, soon, stale } = selection;
  const reason = task === overdue ? t("OverviewTab.attentionOverdue")
    : task === soon ? t("OverviewTab.attentionSoon") : t("OverviewTab.attentionNext");
  const remaining = task && (stale && task.dueOdometerKm !== null
    ? [task.dueDate ? formatDateRu(task.dueDate, 0) : null,
      t("OverviewTab.mileageTarget", { distance: formatOdometerKm(task.dueOdometerKm) })].filter(Boolean).join(" · ")
    : formatMaintenanceRemaining(task));

  return (
    <section className="section-block overview-attention" aria-labelledby="overview-attention-heading">
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 id="overview-attention-heading" className="section-title">{t("OverviewTab.upcomingTasks")}</h2>
      </div>
      {issue && (
        <button type="button" className="overview-row" data-tone={highIssue ? "urgent" : "warn"} onClick={() => onOpenIssue(issue)}>
          <Icon name="alert" size={20} />
          <span className="overview-row-copy grid gap-1 min-w-0 wrap-anywhere">
            <strong dir="auto">{issue.title}</strong>
            <small>{t("CarHeroCard.issueValuePriority", { value: SEVERITY_LABELS[issue.severity] })}</small>
          </span>
          <Icon name="next" size={16} weight="bold" />
        </button>
      )}
      {task && (
        <button type="button" className="overview-row" data-tone={task === overdue ? "urgent" : task === soon ? "warn" : undefined}
          onClick={() => onOpenItem(task)}>
          <Icon name={task === overdue ? "alert" : "calendar"} size={20} />
          <span className="overview-row-copy grid gap-1 min-w-0 wrap-anywhere">
            <strong dir="auto">{task.title}</strong>
            <small>{reason} · {remaining}</small>
          </span>
          <Icon name="next" size={16} weight="bold" />
        </button>
      )}
      {!task && !issue && (
        <p className="overview-state overview-caption grid justify-items-start gap-1 p-2" role={isLoading ? "status" : undefined}>
          {isLoading ? t("OverviewTab.loadingPlan") : maintenance ? t("CarHeroCard.noUpcomingServicePlanned") : t("CarHeroCard.servicePlanUnavailable")}
        </p>
      )}
      <div className="overview-section-links flex flex-wrap">
        <button type="button" className="section-action" onClick={onOpenService}>{t("OverviewTab.fullPlan")}</button>
        <button type="button" className="section-action" onClick={onOpenIssues}>{t("MaintenanceTab.issues")}</button>
        {!readOnly && maintenance?.items.length === 0 && (
          <button type="button" className="section-action" onClick={onAddItem}>{t("MaintenanceTab.planService")}</button>
        )}
      </div>
    </section>
  );
}

export function nextQuickControls(selection: QuickControl[], id: QuickControl): QuickControl[] | null {
  const selected = selection.includes(id);
  if (selected ? selection.length === 3 : selection.length === 5) return null;
  return quickControlIds.filter(control => control === id ? !selected : selection.includes(control));
}

export function saveQuickControls(selection: QuickControl[]) {
  try {
    localStorageOrNull()?.setItem(quickControlsKey, JSON.stringify(selection));
  } catch {
    // Keep the selection in memory even when storage is unavailable.
  }
}

export function QuickControlsSection({
  showTemplates,
  compact = false,
  templates,
  pendingQuickTemplateId,
  isOffline,
  onQuickTemplateTap,
  onManageTemplates,
  onQuickRefuel,
  onOwnership,
  onOpenParking,
  onQuickWash,
  onOpenCarSheet,
  quickSelection,
  customizingQuick,
  onToggleQuickControl,
  onToggleCustomizingQuick,
}: {
  showTemplates: boolean;
  compact?: boolean;
  templates: ExpenseTemplate[];
  pendingQuickTemplateId: number | null;
  isOffline: boolean;
  onQuickTemplateTap: (template: ExpenseTemplate) => void;
  onManageTemplates: (opener: HTMLButtonElement) => void;
  onQuickRefuel: () => void;
  onOwnership: (action: OwnershipAction) => void;
  onOpenParking: () => void;
  onQuickWash: () => void;
  onOpenCarSheet: ComponentProps<typeof CarHeroCard>["onOpenCarSheet"];
  quickSelection: QuickControl[];
  customizingQuick: boolean;
  onToggleQuickControl: (id: QuickControl) => void;
  onToggleCustomizingQuick: () => void;
}) {
  const quickTrayId = useId();

  const quickButtons: Record<QuickControl, ReactNode> = {
    fuel: <button type="button" onClick={onQuickRefuel} data-category="fuel">
      <span className={quickOrb}><Icon name="fuel" size={24} /></span>
      {quickControls.fuel}
    </button>,
    receipt: <button type="button" data-category="service" aria-haspopup="dialog"
      onClick={() => onOwnership({ kind: "ownership", section: "receipt" })}>
      <span className={quickOrb}><Icon name="receipt" size={24} /></span>
      <span>{quickControls.receipt}</span>
    </button>,
    parking: <button type="button" onClick={onOpenParking} data-category="parking" aria-haspopup="dialog">
      <span className={quickOrb}><Icon name="parking" size={24} /></span>
      {quickControls.parking}
    </button>,
    wash: <button type="button" onClick={onQuickWash} data-category="wash">
      <span className={quickOrb}><Icon name="wash" size={24} /></span>
      {quickControls.wash}
    </button>,
    templates: <button type="button" className="quick-action-templates" aria-haspopup="dialog"
      aria-label={compact ? t("QuickTemplateChips.allTemplates") : undefined} onClick={event => onManageTemplates(event.currentTarget)}>
      <span className={quickOrb}><Icon name="bookmark" size={24} /></span>
      {quickControls.templates}
    </button>,
    odometer: <button type="button" className="quick-action-odometer" onClick={() => onOpenCarSheet("odometer")}>
      <span className={quickOrb}><Icon name="gauge" size={24} /></span>
      {quickControls.odometer}
    </button>,
    symptom: <button type="button" className="quick-action-symptom" aria-haspopup="dialog"
      onClick={() => onOwnership({ kind: "ownership", section: "assistant" })}>
      <span className={quickOrb}><Icon name="conversation" size={24} /></span>
      {quickControls.symptom}
    </button>,
  };

  return (
    <>
      <div className="quick-actions-row flex min-w-0 items-start gap-[2px]" data-compact={compact || undefined}>
        <div className="quick-actions grid min-w-0 flex-auto grid-cols-4 gap-[2px] p-1" role="group" aria-label={t("OverviewTab.quickActions")}
          style={compact ? undefined : { gridTemplateColumns: `repeat(${quickSelection.length}, minmax(0, 1fr))` }}>
          {quickSelection.map(id => <Fragment key={id}>{quickButtons[id]}</Fragment>)}
        </div>
        {showTemplates && (
          <button type="button" className="quick-edit-btn mt-[6px] inline-grid size-tap flex-none place-items-center rounded-control" aria-label={t("OverviewTab.customize")}
            title={t("OverviewTab.customize")} aria-expanded={customizingQuick} aria-controls={quickTrayId}
            onClick={onToggleCustomizingQuick}>
            <Icon name="sliders" size={16} />
          </button>
        )}
      </div>
      {showTemplates && (
        <>
          <QuickTemplateChips
            templates={templates}
            pendingTemplateId={pendingQuickTemplateId}
            disabled={isOffline}
            onQuickSave={onQuickTemplateTap}
            onOpenTemplates={onManageTemplates}
          />
          <div className="quick-chip-tray flex-wrap gap-[6px] rounded-card p-2" id={quickTrayId} hidden={!customizingQuick}
            role="group" aria-label={t("OverviewTab.choose3To5QuickActions")}>
            <p>{t("OverviewTab.choose3To5Actions")}</p>
            {quickControlIds.map(id => {
              const selected = quickSelection.includes(id);
              return (
                <button key={id} type="button" aria-pressed={selected}
                  aria-disabled={selected ? quickSelection.length === 3 : quickSelection.length === 5}
                  onClick={() => onToggleQuickControl(id)}>
                  {quickControls[id]}
                </button>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
