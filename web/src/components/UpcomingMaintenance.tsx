import { t } from "../lib/i18n.ts";
import type { MaintenanceItem } from "@shared/types";
import { computeMaintenanceProgress, formatMaintenanceRemaining } from "../lib/maintenance-format.ts";
import { ChevronRightIcon, DocumentIcon, Icon, WrenchIcon } from "./Icons.tsx";
import { MaintenanceItemRow } from "./MaintenanceRows.tsx";

interface UpcomingMaintenanceProps {
  items: MaintenanceItem[];
  openIssuesCount: number;
  onOpenItem: (item: MaintenanceItem) => void;
  onComplete: (item: MaintenanceItem) => void;
  onOpenOdometer: () => void;
  onOpenMaintenance: () => void;
}

export function UpcomingMaintenance({
  items,
  openIssuesCount,
  onOpenItem,
  onComplete,
  onOpenOdometer,
  onOpenMaintenance,
}: UpcomingMaintenanceProps) {
  const urgent = items.filter((item) => item.status !== "ok").slice(0, 3);

  if (urgent.length === 0 && openIssuesCount === 0) {
    // The API orders upcoming items by deadline.
    const next = items.find(item => item.kmRemaining !== null || item.daysRemaining !== null);
    // Without a real upcoming item the generic entry only repeats the "ТО" tab.
    if (!next) return null;
    const progress = computeMaintenanceProgress(next);
    return (
      <button type="button" className="ios-row ios-group maintenance-entry" onClick={() => onOpenItem(next)}>
        <span className="service-dial" aria-hidden="true">
          {progress && (
            <svg className="dial-track" viewBox="0 0 52 52" fill="none" strokeWidth="4">
              <circle cx="26" cy="26" r="23" stroke="var(--fill)" />
              <circle cx="26" cy="26" r="23" pathLength="100" stroke="var(--tint)" strokeDasharray="100"
                strokeLinecap="round" strokeDashoffset={100 - progress.percent} />
            </svg>
          )}
          {next.kind === "document" ? <DocumentIcon /> : <WrenchIcon size={22} />}
        </span>
        <span className="maintenance-row-text">
          <strong>{next.title}</strong>
          <span className="maintenance-meta">{formatMaintenanceRemaining(next)}</span>
        </span>
        <span className="chevron"><ChevronRightIcon /></span>
      </button>
    );
  }

  return (
    <section className="section-block" aria-labelledby="overview-upcoming-heading">
      <div className="section-head">
        <h2 id="overview-upcoming-heading" className="section-title">{t("UpcomingMaintenance.upcomingTasks")}</h2>
        <button type="button" className="section-action" onClick={onOpenMaintenance}>{t("UpcomingMaintenance.allTasks")}</button>
      </div>
      <div className="ios-group">
        {urgent.map((item) => <MaintenanceItemRow key={item.id} item={item} onOpen={onOpenItem} onComplete={onComplete} />)}
        <div className="maintenance-actions maintenance-overview-actions">
          <button type="button" className="maintenance-action" onClick={onOpenOdometer}><Icon name="gauge" size={17} /> {t("UpcomingMaintenance.mileage")}</button>
          {openIssuesCount > 0 ? (
            <button type="button" className="maintenance-action maintenance-count-action" onClick={onOpenMaintenance}>
              {t("UpcomingMaintenance.openIssues")} <span className="maintenance-badge">{openIssuesCount}</span>
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
