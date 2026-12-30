import { t } from "../lib/i18n.ts";
import type { CarIssue, MaintenanceItem, MaintenanceStatus } from "@shared/types";
import { daysSinceIsoDate, formatDateRu } from "../lib/date.ts";
import { computeMaintenanceProgress, formatMaintenanceRemaining } from "../lib/maintenance-format.ts";
import { computeOilEngineHours, type OilEngineHoursConfig } from "../lib/oil-engine-hours.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { Icon } from "../ui/Icon.tsx";
import { RecordByline } from "./RecordByline.tsx";
import { OilDualProgressBars } from "./OilEngineHoursCard.tsx";

const STATUS_LABELS: Record<MaintenanceStatus, string> = {
  overdue: t("MaintenanceRows.overdue"),
  due_soon: t("MaintenanceRows.soon"),
  ok: t("MaintenanceRows.scheduled"),
};

export const SEVERITY_LABELS: Record<CarIssue["severity"], string> = {
  low: t("MaintenanceRows.low"),
  medium: t("MaintenanceRows.medium"),
  high: t("MaintenanceRows.high"),
};

export function MaintenanceStatusPill({ status, count }: { status: MaintenanceStatus; count?: number }) {
  return (
    <span className="maintenance-badge inline-flex items-center wrap-anywhere" data-level={status}>
      {STATUS_LABELS[status]}{count !== undefined ? ` · ${count}` : null}
    </span>
  );
}

export function MaintenanceForecastDate({ date }: { date: MaintenanceItem["estimatedDueDate"] }) {
  if (!date) {
    return null;
  }
  return (
    <span className="maintenance-meta">
      {t("MaintenanceRows.estimatedByMileage")} <time dateTime={date}>{formatDateRu(date, new Date().getFullYear())}</time>
    </span>
  );
}

export function MaintenanceItemRow({
  item,
  grouped = false,
  oilHoursConfig,
  carOdometerKm,
  onOpen,
  onComplete,
  onPostpone,
}: {
  item: MaintenanceItem;
  grouped?: boolean;
  oilHoursConfig?: OilEngineHoursConfig;
  carOdometerKm?: number;
  onOpen: (item: MaintenanceItem) => void;
  onComplete?: (item: MaintenanceItem) => void;
  onPostpone?: (item: MaintenanceItem) => void;
}) {
  const progress = computeMaintenanceProgress(item);
  const oilProgress = oilHoursConfig ? computeOilEngineHours(item, carOdometerKm, oilHoursConfig) : null;
  const { canChangeRecord, canCompleteMaintenance } = useGarageAccess();
  const complete = canCompleteMaintenance(item) ? onComplete : undefined;
  const postpone = canChangeRecord(item.createdBy) ? onPostpone : undefined;

  return (
    <div className="maintenance-row">
      <button type="button" className="ios-row maintenance-row-main" onClick={() => onOpen(item)}>
        <span className="row-glyph">
          {item.kind === "service" ? <Icon name="service" size={18} /> : <Icon name="document" size={18} />}
        </span>
        <span className="maintenance-row-text grid gap-1 min-w-0">
          <span className="maintenance-row-title">{item.title}</span>
          <span className="maintenance-meta tnum">{formatMaintenanceRemaining(item)}</span>
          <RecordByline author={item.createdBy} />
          <MaintenanceForecastDate date={item.estimatedDueDate} />
          {item.lastAmountKopecks != null ? (
            <span className="maintenance-meta">{t("MaintenanceRows.lastTime")} {formatKopecks(item.lastAmountKopecks)}</span>
          ) : null}
          {item.expectedAmountKopecks != null ? (
            <span className="maintenance-meta">{t("MaintenanceRows.expected")} {formatKopecks(item.expectedAmountKopecks)}</span>
          ) : null}
          {oilProgress && oilHoursConfig ? (
            <OilDualProgressBars item={item} odometerKm={carOdometerKm} config={oilHoursConfig} />
          ) : progress ? (
            <span className="maintenance-progress" data-level={item.status} aria-hidden="true">
              <span style={{ width: `${progress.percent}%` }} />
            </span>
          ) : null}
        </span>
        {grouped ? (
          <span className="sr-only">{STATUS_LABELS[item.status]}</span>
        ) : (
          <MaintenanceStatusPill status={item.status} />
        )}
        <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
      </button>
      {complete || postpone ? (
        <div className="maintenance-actions maintenance-row-actions">
          {complete ? (
            <button type="button" className="maintenance-action primary" aria-label={t("MaintenanceRows.completeTitle", { title: item.title })} onClick={() => complete(item)}>
              {t("MaintenanceRows.completed")}
            </button>
          ) : null}
          {postpone ? (
            <button type="button" className="maintenance-action" aria-label={t("MaintenanceRows.postponeTitle", { title: item.title })} onClick={() => postpone(item)}>
              {t("MaintenanceRows.postpone")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function MaintenanceOdometer({
  odometerKm,
  odometerUpdatedAt,
}: {
  odometerKm: number | undefined;
  odometerUpdatedAt: string | null | undefined;
}) {
  const staleDays = daysSinceIsoDate(odometerUpdatedAt);
  const isStale = staleDays !== null && staleDays >= 30;

  return (
    <div className="maintenance-row-text grid gap-1 min-w-0">
      <span className="maintenance-row-title tnum">{odometerKm ? formatOdometerKm(odometerKm) : t("MaintenanceRows.mileageUnknown")}</span>
      {odometerUpdatedAt ? (
        <span className={`maintenance-meta${isStale ? " is-stale" : ""}`}>
          {isStale
            ? t("MaintenanceRows.readingOnFormatDateRuStaleDaysDaysAgo", { formatDateRu: formatDateRu(odometerUpdatedAt), staleDays: staleDays })
            : t("MaintenanceRows.readingOnFormatDateRu", { formatDateRu: formatDateRu(odometerUpdatedAt) })}
        </span>
      ) : null}
    </div>
  );
}
