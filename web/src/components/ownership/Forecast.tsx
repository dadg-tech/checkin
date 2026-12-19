import { t } from '../../lib/i18n.ts';
import { useMemo, useState } from "react";
import type { ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
import { formatDateRu, formatMonthRu } from "../../lib/date.ts";
import { buildForecast, type ForecastEntry, type ForecastMonths } from "../../lib/forecast.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";
import "./Forecast.css";

interface ForecastProps {
  initial?: ForecastResult;
  items: MaintenanceItem[];
  readings: OdometerReading[];
  today: string;
}

function byMonth(entries: ForecastEntry[]) {
  const groups = new Map<string, { entries: ForecastEntry[]; total: number; priced: number }>();
  for (const entry of entries) {
    const month = entry.date.slice(0, 7);
    const group = groups.get(month) ?? { entries: [], total: 0, priced: 0 };
    group.entries.push(entry);
    if (entry.amountKopecks != null) {
      group.total += entry.amountKopecks;
      group.priced++;
    }
    groups.set(month, group);
  }
  return [...groups];
}

export function Forecast({ initial, items, readings, today }: ForecastProps) {
  const [months, setMonths] = useState<ForecastMonths>(3);
  const plan = useMemo(() => months === 3 && initial ? initial : buildForecast(items, readings, today, months),
    [initial, items, readings, today, months]);
  const groups = byMonth(plan.entries);
  const max = Math.max(0, ...groups.map(([, group]) => group.total));
  const hasMileageGap = plan.unscheduled.length > 0 || plan.calendarOnly.length > 0;
  const year = Number(today.slice(0, 4));
  return (
    <div className="own-stack">
      <div role="group" aria-label={t("Forecast.forecastPeriod")} className="own-switch">
        {([3, 6, 12] as const).map(n => (
          <button type="button" key={n} aria-pressed={months === n} onClick={() => setMonths(n)}>{n} {t("Forecast.mo")}</button>
        ))}
      </div>
      <div className="own-card own-stack" role="status" aria-atomic="true">
        <div>
          <div className="own-note">{t("Forecast.maintenanceAndDocuments")} {formatDateRu(today)} — {formatDateRu(plan.until, year)}</div>
          {plan.entries.length > plan.unknownCount ? (
            <>
              <div className="own-value">{money(plan.totalKopecks)}</div>
              <div>{t("Forecast.averageMonthlyReserve")} {money(plan.monthlyReserveKopecks)}</div>
            </>
          ) : plan.entries.length ? (
            <strong>{t("Forecast.addJobCostsUnderMaintenance")}</strong>
          ) : (
            <strong>{items.length === 0 ? t("Forecast.addTasksAndDocumentsUnderMaintenance") :
              plan.incomplete ? t("Forecast.insufficientDataForAForecast") : t("Forecast.noExpensesArePlannedForThisPeriod")}</strong>
          )}
        </div>
        {plan.unknownCount > 0 && <p className="own-note">{t("Forecast.theTotalExcludesItemsWithoutAPrice")}{plan.unknownCount}).</p>}
        {plan.missingTarget.length > 0 && (
          <p className="own-note">
            {t(
              `Чтобы учесть «${plan.missingTarget.join("», «")}», укажите дату или пробег следующего выполнения в разделе «ТО».`,
              `To include “${plan.missingTarget.join("”, “")}”, set the next due date or mileage under Maintenance.`,
            )}
          </p>
        )}
        {hasMileageGap && (
          <div className="own-note">
            {plan.unscheduled.length > 0 && <p>{t(`Не удалось рассчитать срок по пробегу для «${plan.unscheduled.join("», «")}».`, `Could not calculate the mileage deadline for “${plan.unscheduled.join("”, “")}”.`)}</p>}
            {plan.calendarOnly.length > 0 && <p>{t(`Учитываем только дату для «${plan.calendarOnly.join("», «")}».`, `Using the date only for “${plan.calendarOnly.join("”, “")}”.`)}</p>}
            {t("Forecast.aForecastRequiresIncreasingOdometerReadingsOnTwo")}
          </div>
        )}
      </div>
      {groups.map(([month, group]) => (
        <section key={month} className="own-card own-stack">
          <div>
            <div className="own-row">
              <strong>{formatMonthRu(month)}</strong>
              <strong>{group.priced ? money(group.total) : t("Forecast.noPrice")}</strong>
            </div>
            {max > 0 && group.priced > 0 && (
              <progress className="forecast-bar" aria-hidden="true" max={max} value={group.total} />
            )}
          </div>
          {group.entries.map(entry => (
            <div key={entry.itemId + "/" + entry.date} className="own-row">
              <div>
                {entry.title}
                <div className="own-note">
                  {entry.reason === "overdue" ? t("Forecast.overdue") : formatDateRu(entry.date)}
                  {entry.reason === "mileage" && t("Forecast.basedOnMileage")}
                  {entry.source === "history" && t("Forecast.priceFromTheLastJob")}
                </div>
              </div>
              <span>{entry.amountKopecks != null ? money(entry.amountKopecks) : t("Forecast.noPrice")}</span>
            </div>
          ))}
        </section>
      ))}
      <p className="own-note">
        {t("Forecast.weUseWhicheverIsDueFirstTheDate")}
      </p>
    </div>
  );
}
