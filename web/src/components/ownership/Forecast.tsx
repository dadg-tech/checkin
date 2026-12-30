import { ChoiceGroup } from "../../ui/ChoiceGroup.tsx";
import { t } from '../../lib/i18n.ts';
import { useMemo, useState } from "react";
import type { ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, formatMonthRu } from "../../lib/date.ts";
import { buildForecast, buildSpendingBudget, mileageRate, type BudgetOverlapResolution, type ForecastEntry, type ForecastMonths } from "../../lib/forecast.ts";
import { useCarQuery, useSummaryQuery, useTemplatesQuery } from "../../lib/queries.ts";
import { currentCurrency, formatWrappableKopecks as money, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { ForecastAccuracy } from "./ForecastAccuracy.tsx";
import "./Forecast.css";

interface ForecastProps {
  initial?: ForecastResult;
  items?: MaintenanceItem[];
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
  const { userId, carId, currency } = useCarScope();
  const [selectedMonths, setMonths] = useState<ForecastMonths>(3);
  const months = items ? selectedMonths : 3;
  const plan = useMemo(() => months === 3 && initial ? initial : buildForecast(items ?? [], readings, today, months),
    [initial, items, readings, today, months]);
  const groups = byMonth(plan.entries);
  const max = Math.max(0, ...groups.map(([, group]) => group.total));
  const hasMileageGap = plan.unscheduled.length > 0 || plan.calendarOnly.length > 0;
  const year = Number(today.slice(0, 4));
  return (
    <div className="own-stack">
      {items && <ChoiceGroup className="own-switch flex flex-wrap" label={t("Forecast.forecastPeriod")}
        choices={[3, 6, 12]} value={months} onChange={setMonths}>
        {n => <>{n} {t("Forecast.mo")}</>}
      </ChoiceGroup>}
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
            <strong>{items?.length === 0 ? t("Forecast.addTasksAndDocumentsUnderMaintenance") :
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
      <BudgetForecast key={`${userId}:${carId}:${currency}`} today={today} plan={plan} months={months} readings={readings} />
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

function budgetAmount(input: string): number | null {
  return /^0+([.,]0{1,2})?$/.test(input.trim()) ? 0 : parseRublesToKopecks(input);
}

export function BudgetForecast({ today, plan, months, readings }: {
  today: string; plan: ForecastResult; months: ForecastMonths; readings: OdometerReading[];
}) {
  const month = today.slice(0, 7);
  const summary = useSummaryQuery(month);
  const templates = useTemplatesQuery(true);
  const car = useCarQuery();
  const norm = summary.data?.month === month && !summary.isPlaceholderData ? summary.data.monthlyNorm : undefined;
  const [running, setRunning] = useState("");
  const [spring, setSpring] = useState("");
  const [autumn, setAutumn] = useState("");
  const [variation, setVariation] = useState("10");
  const [overlapResolutions, setOverlapResolutions] = useState<Partial<Record<string, BudgetOverlapResolution>>>({});
  const rate = mileageRate(readings, today);
  const stats = car.data?.fuelStats;
  const usesFuelTemplate = templates.data?.items.some(template => template.recurrenceKind && template.category === "fuel");
  const kmPerMonth = rate ? rate.km / rate.days * 30 : null;
  const mileageFuel = !usesFuelTemplate && kmPerMonth != null &&
    stats?.avgLitersPer100Km != null && stats.lastPricePerLiterKopecks != null
    ? Math.round(kmPerMonth * stats.avgLitersPer100Km / 100 * stats.lastPricePerLiterKopecks)
    : null;
  const historicalFuel = norm?.budgetFuelKopecks;
  const otherRunning = norm?.budgetOtherRunningKopecks;
  const fuel = mileageFuel ?? historicalFuel;
  const legacy = !templates.data?.items.some(template => template.recurrenceKind) ? norm?.recurringKopecks : undefined;
  const estimate = fuel != null || otherRunning != null
    ? Math.max(0, fuel ?? 0) + Math.max(0, otherRunning ?? 0)
    : legacy == null ? null : Math.max(0, legacy);
  const hasHistoricalEstimate = (norm?.historyMonths ?? 0) > 0 &&
    (otherRunning != null || (mileageFuel == null && (historicalFuel != null || legacy != null)));
  const runningIncomplete = !running.trim() && legacy == null && (fuel == null || otherRunning == null);
  const amount = running.trim() ? budgetAmount(running) : estimate;
  const springKopecks = spring.trim() ? budgetAmount(spring) : 0;
  const autumnKopecks = autumn.trim() ? budgetAmount(autumn) : 0;
  const variationPercent = variation.trim() ? Number(variation) : 10;
  const invalid = Boolean(running.trim() && amount == null) || springKopecks == null || autumnKopecks == null ||
    !Number.isFinite(variationPercent) || variationPercent < 0 || variationPercent > 100;
  const budget = invalid ? null : buildSpendingBudget({
    today, months, plan, templates: templates.data?.items, runningKopecks: amount,
    seasonal: { springKopecks: springKopecks ?? 0, autumnKopecks: autumnKopecks ?? 0 },
    variationPercent, runningIncomplete, overlapResolutions,
  });
  return (
    <details className="own-card">
      <summary>{t("ForecastBudget.title")}</summary>
      <div className="own-stack">
        <label>
          {t("ForecastBudget.running")} · {currentCurrency()}
          <input inputMode="decimal" value={running} onChange={e => setRunning(e.target.value)}
            placeholder={estimate == null ? undefined : kopecksToInputString(estimate)}
            aria-invalid={Boolean(running.trim() && amount == null)} />
        </label>
        <label>
          {t("ForecastBudget.spring")}
          <input inputMode="decimal" value={spring} onChange={e => setSpring(e.target.value)} aria-invalid={springKopecks == null} />
        </label>
        <label>
          {t("ForecastBudget.autumn")}
          <input inputMode="decimal" value={autumn} onChange={e => setAutumn(e.target.value)} aria-invalid={autumnKopecks == null} />
        </label>
        <label>
          {t("ForecastBudget.variation")}
          <input type="number" min="0" max="100" value={variation} onChange={e => setVariation(e.target.value)} />
        </label>
        {invalid && <p role="alert" className="own-error">{t("ForecastBudget.invalid")}</p>}
        {hasHistoricalEstimate && norm && estimate != null && <p className="own-note">
          {t("ForecastBudget.history", { months: norm.historyMonths, amount: money(estimate) })}
        </p>}
        {estimate == null && <p className="own-note">
          {summary.isLoading ? t("ForecastBudget.loading") : t("ForecastBudget.manual")}
        </p>}
        {mileageFuel != null && !running.trim() && <p className="own-note">
          {t("ForecastBudget.mileageFuel", { amount: money(mileageFuel) })}
        </p>}
        {norm?.backtest && <p className="own-note">
          {t("ForecastBudget.backtest", {
            month: formatMonthRu(norm.backtest.lastMonth),
            expected: money(norm.backtest.expectedKopecks),
            actual: money(norm.backtest.actualKopecks),
            count: norm.backtest.months,
            error: money(norm.backtest.meanAbsoluteErrorKopecks),
          })}
        </p>}
        <p className="own-note">{t("ForecastBudget.scope")}</p>
        {budget && <>
          <div role="status">
            <div className="own-value">{money(budget.totalKopecks)}</div>
            <div>{t("ForecastBudget.monthly")} {money(budget.monthlyReserveKopecks)}</div>
            {budget.incomplete && <p className="own-note">{t("ForecastBudget.incomplete")}</p>}
          </div>
          <p className="own-note">
            {t("ForecastBudget.range", {
              low: money(budget.lowerKopecks), expected: money(budget.totalKopecks),
              high: money(budget.higherKopecks), percent: variationPercent,
            })}
          </p>
          {budget.overlaps.map(({ recurringKey, payment }) => (
            <label key={recurringKey}>
              {t("ForecastBudget.overlap", { title: payment.title, date: formatDateRu(payment.date) })}
              <select value={overlapResolutions[recurringKey] ?? ""} onChange={event => {
                const value = event.target.value;
                setOverlapResolutions(previous => ({
                  ...previous, [recurringKey]: value === "once" || value === "both" ? value : undefined,
                }));
              }}>
                <option value="">{t("ForecastBudget.reviewOverlap")}</option>
                <option value="once">{t("ForecastBudget.countOnce")}</option>
                <option value="both">{t("ForecastBudget.countBoth")}</option>
              </select>
            </label>
          ))}
          {budget.periods.map(period => (
            <div key={period.from} className="own-row">
              <span>{formatDateRu(period.from)} – {formatDateRu(period.until)}</span>
              <strong>{money(period.totalKopecks)}{period.unknownCount > 0 && " + ?"}</strong>
            </div>
          ))}
        </>}
        <ForecastAccuracy budget={budget} />
      </div>
    </details>
  );
}
