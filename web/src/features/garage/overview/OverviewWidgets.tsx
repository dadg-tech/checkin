import { t } from "../../../lib/i18n.ts";
import {
  Fragment, useId,
  type ComponentProps, type ReactNode,
} from "react";
import type {
  CarIssue,
  ExpenseTemplate,
  MaintenanceOverviewResponse,
  ParkingSession,
} from "@shared/types";
import { localStorageOrNull } from "../../../lib/runtime-guards.ts";
import type { OwnershipAction } from "../../../components/ownership/OwnershipEntry.tsx";
import { formatMaintenanceRemaining } from "../../../lib/maintenance-format.ts";
import { formatParkingCountdown, formatParkingElapsed } from "../../../lib/parking-sms.ts";
import { useParkingClock } from "../../../lib/use-parking-clock.ts";
import type { CarHeroCard } from "../../../components/CarHeroCard.tsx";
import { CategoryIcon, ChevronRightIcon, Icon, SlidersIcon } from "../../../components/Icons.tsx";
import { QuickTemplateChips } from "../../../components/QuickTemplateChips.tsx";
import { SEVERITY_LABELS } from "../../../components/MaintenanceRows.tsx";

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
  return <div className="overview-tools">
    <button type="button" className="guide-entry parking-entry" aria-haspopup="dialog" onClick={onOpen}
      data-tone={timer?.isExpired ? "expired" : timer?.isWarning ? "warning" : undefined}>
      <CategoryIcon category="parking" size={24} />
      <span>{t("OverviewTab.parking")}<small className="tnum">{[spot, timeLabel].filter(Boolean).join(" · ")}</small></span>
      <Icon name="next" size={16} />
    </button>
  </div>;
}

export function HomeAttentionStrip({ maintenance, issues, onOpenService, onOpenIssues }: {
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

  return (
    <>
      <div className="quick-actions-row">
        <div className="quick-actions" role="group" aria-label={t("OverviewTab.quickActions")}
          style={{ gridTemplateColumns: `repeat(${quickSelection.length}, minmax(0, 1fr))` }}>
          {quickSelection.map(id => <Fragment key={id}>{quickButtons[id]}</Fragment>)}
        </div>
        {showTemplates && (
          <button type="button" className="quick-edit-btn" aria-label={t("OverviewTab.customize")}
            title={t("OverviewTab.customize")} aria-expanded={customizingQuick} aria-controls={quickTrayId}
            onClick={onToggleCustomizingQuick}>
            <SlidersIcon size={16} />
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
          <div className="quick-chip-tray" id={quickTrayId} hidden={!customizingQuick}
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
