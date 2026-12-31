import { useMemo, useState } from "react";
import { formatFullDateRu, todayIso } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { useOdometerQuery } from "../lib/queries.ts";
import { servicePredictions } from "../lib/service-prediction.ts";
import type { MaintenanceTabProps } from "./maintenance-tab-types.ts";
import { Icon } from "../ui/Icon.tsx";

type Props = Pick<MaintenanceTabProps, "onOpenItem"> & {
  maintenance: NonNullable<MaintenanceTabProps["maintenance"]["data"]>;
};

const reason = {
  overdue: t("ServicePredictions.overdueOnSchedule"),
  plan: t("ServicePredictions.scheduledDate"),
  plannedMileage: t("ServicePredictions.scheduledMileage"),
  historyMileage: t("ServicePredictions.pastServiceDistances"),
  historyTime: t("ServicePredictions.pastServiceDates"),
};

export function ServicePredictions({ maintenance, onOpenItem }: Props) {
  const { items: tasks, serviceHistory } = maintenance;
  const [expanded, setExpanded] = useState(false);
  const enabled = tasks.some(task => task.kind === "service");
  const readings = useOdometerQuery(enabled);
  const today = todayIso();
  const { rate, rows } = useMemo(() =>
    servicePredictions(tasks, serviceHistory ?? [], readings.data?.items ?? [], today),
  [tasks, serviceHistory, readings.data, today]);
  if (!enabled || readings.isPending) return null;
  if (readings.isError && !rows.some(row => row.date)) {
    return <p className="ios-group maintenance-empty">{t("ServicePredictions.refreshYourOdometerReadingsToSeePredictions")}</p>;
  }
  if (!rows.length) return null;
  const next = rows[0]!;
  return (
    <section className="ios-group" aria-label={t("ServicePredictions.servicePredictions")}>
      <button type="button" className="ios-row maintenance-row-main" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span className="maintenance-row-text grid gap-1 min-w-0">
          <span className="maintenance-row-title">{t("ServicePredictions.whenToPlanService")}</span>
          <span className="maintenance-meta">{next.date
            ? <>{next.task.title} · {next.date <= today ? t("ServicePredictions.reviewNow") : formatFullDateRu(next.date)}</>
            : t("ServicePredictions.notEnoughDataYet")}</span>
        </span>
        <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
      </button>
      {expanded && (
        <>
          <div className="health-explanation grid gap-2">
            <p className="maintenance-meta">{t("ServicePredictions.weShowTheEarliestEstimateFromYourSchedule")}</p>
            <p className="maintenance-meta">{rate
              ? t(`За ${rate.days} дн. пройдено ${formatOdometerKm(rate.km)}. Последний замер — ${formatFullDateRu(rate.latest)}.`,
                `You drove ${formatOdometerKm(rate.km)} over ${rate.days} days. Last reading on ${formatFullDateRu(rate.latest)}.`)
              : t("ServicePredictions.mileageEstimatesNeedIncreasingReadingsAtLeast14")}</p>
          </div>
          {rows.map(({ task, date, history, basis }) => (
            <button type="button" key={task.id} className="ios-row plain-sep maintenance-row-main" onClick={() => onOpenItem(task)}>
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{task.title}</span>
                <span className="maintenance-meta">{date && basis
                  ? <>{reason[basis]} · {formatFullDateRu(date)}{date <= today && <> · {t("ServicePredictions.reviewNow")}</>}</>
                  : t("ServicePredictions.noReliableDateYet")}</span>
                {task.dueOdometerKm != null && <span className="maintenance-meta">{reason.plannedMileage} · {formatOdometerKm(task.dueOdometerKm)}</span>}
                {history ? (
                  <>
                    <span className="maintenance-meta">
                      {t("ServicePredictions.countServicesLastOnFormatFullDateRu", { count: history.count, formatFullDateRu: formatFullDateRu(history.last) })}
                    </span>
                    <span className="maintenance-meta">
                      {t("ServicePredictions.medianIntervalTypicalDaysDays", { typicalDays: history.typicalDays })}
                      {history.targetKm != null && history.typicalKm != null &&
                        <> · {formatOdometerKm(history.typicalKm)} → {formatOdometerKm(history.targetKm)}</>}
                    </span>
                  </>
                ) : (
                  <span className="maintenance-meta">{t("ServicePredictions.intervalEstimatesNeedAtLeastThreeLinkedServices")}</span>
                )}
              </span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          ))}
        </>
      )}
    </section>
  );
}
