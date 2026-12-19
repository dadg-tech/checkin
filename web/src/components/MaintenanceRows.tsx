import { t } from "../lib/i18n.ts";
import type { CarIssue, MaintenanceItem, MaintenanceStatus } from "@shared/types";
import { daysSinceIsoDate, formatDateRu } from "../lib/date.ts";
import { computeMaintenanceProgress, formatMaintenanceRemaining } from "../lib/maintenance-format.ts";
import { computeOilEngineHours, type OilEngineHoursConfig } from "../lib/oil-engine-hours.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { ChevronRightIcon, DocumentIcon, WrenchIcon } from "./Icons.tsx";
import { RecordByline } from "./RecordByline.tsx";
import { OilDualProgressBars } from "./OilEngineHoursCard.tsx";

const STATUS_LABELS: Record<MaintenanceStatus, string> = {
  overdue: t("Просрочено", "Overdue"),
  due_soon: t("Скоро", "Soon"),
  ok: t("По плану", "Scheduled"),
};

export const SEVERITY_LABELS: Record<CarIssue["severity"], string> = {
  low: t("Низкая", "Low"),
  medium: t("Средняя", "Medium"),
  high: t("Высокая", "High"),
};

export function MaintenanceStatusPill({ status, count }: { status: MaintenanceStatus; count?: number }) {
  return (
    <span className="maintenance-badge" data-level={status}>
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
      {t("По пробегу: примерно", "Estimated by mileage")} <time dateTime={date}>{formatDateRu(date, new Date().getFullYear())}</time>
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
  const { canChangeRecord } = useGarageAccess();
  const canChange = canChangeRecord(item.createdBy);

  return (
    <div className="maintenance-row">
      <button type="button" className="ios-row maintenance-row-main" onClick={() => onOpen(item)}>
        <span className="row-glyph">
          {item.kind === "service" ? <WrenchIcon /> : <DocumentIcon />}
        </span>
        <span className="maintenance-row-text">
          <span className="maintenance-row-title">{item.title}</span>
          <span className="maintenance-meta tnum">{formatMaintenanceRemaining(item)}</span>
          <RecordByline author={item.createdBy} />
          <MaintenanceForecastDate date={item.estimatedDueDate} />
          {item.lastAmountKopecks != null ? (
            <span className="maintenance-meta">{t("В прошлый раз", "Last time")} {formatKopecks(item.lastAmountKopecks)}</span>
          ) : null}
          {item.expectedAmountKopecks != null ? (
            <span className="maintenance-meta">{t("Ожидается", "Expected")} {formatKopecks(item.expectedAmountKopecks)}</span>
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
        <span className="chevron"><ChevronRightIcon /></span>
      </button>
      {canChange && (onComplete || onPostpone) ? (
        <div className="maintenance-actions maintenance-row-actions">
          {onComplete ? (
            <button type="button" className="maintenance-action primary" aria-label={`Выполнено: ${item.title}`} onClick={() => onComplete(item)}>
              {t("Выполнено", "Completed")}
            </button>
          ) : null}
          {onPostpone ? (
            <button type="button" className="maintenance-action" aria-label={`Отложить: ${item.title}`} onClick={() => onPostpone(item)}>
              {t("Отложить", "Postpone")}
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
    <div className="maintenance-row-text">
      <span className="maintenance-row-title tnum">{odometerKm ? formatOdometerKm(odometerKm) : t("Пробег не указан", "Mileage unknown")}</span>
      {odometerUpdatedAt ? (
        <span className={`maintenance-meta${isStale ? " is-stale" : ""}`}>
          {isStale
            ? `Замер ${formatDateRu(odometerUpdatedAt)} · ${staleDays} дн. назад`
            : `Замер ${formatDateRu(odometerUpdatedAt)}`}
        </span>
      ) : null}
    </div>
  );
}
