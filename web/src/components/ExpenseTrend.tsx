import { t } from "../lib/i18n.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon.tsx";
import type { MonthlyExpensePoint } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { formatMonthRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatSignedKopecks, formatSignedPercent, formatWrappableKopecks } from "../lib/money.ts";
import { useMonthlyAnalyticsQuery } from "../lib/queries.ts";
import { pairYoYMonths, shiftMonthYear } from "../lib/yoy-trend.ts";
import "./ExpenseTrendYoY.css";

const ExpenseBars = lazy(() => import("./TrendPlot.tsx").then(module => ({ default: module.ExpenseBars })));

const WINDOWS = [6, 12] as const;

function axisMaximum(peak: number): number {
  if (peak === 0) return 0;
  const half = Math.ceil(peak / 2);
  const magnitude = 10 ** Math.floor(Math.log10(half));
  const unit = half / magnitude;
  const step = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return 2 * magnitude * step;
}

function TrendPlot({
  months,
  month,
  previousMonths,
  onOpenMonth,
}: {
  months: MonthlyExpensePoint[];
  month: string;
  previousMonths?: MonthlyExpensePoint[];
  onOpenMonth: (month: string) => void;
}) {
  const [inspectedMonth, setInspectedMonth] = useState(month);
  const plot = useRef<HTMLOListElement>(null);
  const point = months.find((item) => item.month === inspectedMonth) ?? months.at(-1);
  const summary = previousMonths
    ? pairYoYMonths(months, previousMonths, { currentMonth: todayIso().slice(0, 7) })
    : null;
  const peak = months.reduce((max, item) => Math.max(max, Math.abs(item.totalKopecks)), 0);
  const previousPeak = summary
    ? summary.months.reduce((max, item) => Math.max(max, Math.abs(item.previousKopecks)), 0)
    : 0;
  const maximum = axisMaximum(Math.max(peak, previousPeak));
  const hasNegative = months.some((item) => item.totalKopecks < 0) ||
    Boolean(summary?.months.some((item) => item.previousKopecks < 0));
  const pointPair = point && summary
    ? summary.months.find((item) => item.month === point.month)
    : undefined;
  const pointPercent = pointPair ? formatSignedPercent(pointPair.deltaPercent) : null;
  const totalPercent = summary ? formatSignedPercent(summary.totalDeltaPercent) : null;
  const totalTrend = summary && summary.totalDeltaKopecks > 0
    ? "up"
    : summary && summary.totalDeltaKopecks < 0
      ? "down"
      : "flat";

  // Keep the selected bar visible when the 12-month plot exceeds its panel.
  // Scroll only the plot, preserving the dashboard's vertical position.
  useLayoutEffect(() => {
    const list = plot.current;
    const bar = list?.querySelector('[aria-pressed="true"]');
    if (!list || !bar) return;
    const bounds = list.getBoundingClientRect();
    const selected = bar.getBoundingClientRect();
    if (selected.left < bounds.left) list.scrollLeft += selected.left - bounds.left;
    else if (selected.right > bounds.right) list.scrollLeft += selected.right - bounds.right;
  }, [point?.month, maximum]);

  if (maximum === 0 && !months.some((item) => item.entryCount > 0) &&
    !summary?.months.some((item) => item.previousEntryCount > 0)) {
    return <p className="expenses-status" role="status">{t("ExpenseTrend.noExpensesThisPeriodChooseADifferentMonth")}</p>;
  }

  return (
    <>
      {point ? (
        <div className="expenses-trend-reading">
          <span>{formatMonthRu(point.month)}</span>
          <strong className="tnum">{formatWrappableKopecks(point.totalKopecks)}</strong>
          <span className="expenses-meta tnum">{t("ExpenseTrend.transactions")} {point.entryCount}</span>
          {pointPair && summary ? (
            <span className="expenses-yoy-month-delta tnum">
              {t("ExpenseTrend.lastYear")} {formatKopecks(pointPair.previousKopecks)} ·{" "}
              {pointPair.inProgress ? t("ExpenseTrend.partialMonth") : pointPercent ?? "—"}
            </span>
          ) : null}
          {point.month !== month ? (
            <button
              type="button"
              className="expenses-control expenses-trend-open"
              onClick={() => onOpenMonth(point.month)}
            >
              {t("ExpenseTrend.openMonth")}
            </button>
          ) : null}
        </div>
      ) : null}
      {maximum > 0 && (
        <p className="expenses-meta expenses-trend-scale">
          {t("ExpenseTrend.scale")}{hasNegative ? t("ExpenseTrend.absolute") : ""}: 0 · {formatKopecks(maximum / 2)} · {formatKopecks(maximum)}
        </p>
      )}
      <ol ref={plot} className="expenses-list expenses-trend-plot" data-months={months.length}
        onPointerMove={event => {
          const list = event.currentTarget;
          if (event.buttons !== 1 || list.scrollWidth > list.clientWidth) return;
          const index = Math.floor((event.clientX - list.getBoundingClientRect().left) / list.clientWidth * months.length);
          if (months[index]) setInspectedMonth(months[index].month);
        }}>
        <li className="expenses-trend-bars" aria-hidden="true" style={{ gridColumn: `1 / span ${months.length}` }}>
          <Suspense fallback={null}>
            <ExpenseBars months={months} previous={summary?.months} selected={point?.month} maximum={maximum} />
          </Suspense>
        </li>
        {months.map((item, index) => {
          const fullMonth = formatMonthRu(item.month);
          const current = item.month === month;
          const pair = summary?.months[index];
          return (
            <li key={item.month} style={{ gridColumn: index + 1 }}>
              <button
                type="button"
                aria-label={`${fullMonth}: ${formatKopecks(item.totalKopecks)}${pair ? `, ${t("ExpenseTrend.lastYear")} ${formatKopecks(pair.previousKopecks)}` : ""}${pair?.inProgress ? t("ExpenseTrend.partialMonth2") : ""}`}
                aria-pressed={item.month === point?.month}
                aria-current={current ? "date" : undefined}
                onClick={() => setInspectedMonth(item.month)}
              >
                <span className="expenses-trend-mark" aria-hidden="true" />
                <span className="expenses-trend-label" aria-hidden="true">
                  <span>{fullMonth.slice(0, 3).toLowerCase()}</span>
                  {index === 0 || item.month.endsWith("-01") ? (
                    <span className="expenses-trend-year tnum">{item.month.slice(0, 4)}</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {summary ? (
        <div
          className="expenses-yoy-summary tnum"
          aria-label={summary.inProgressMonth
            ? t("ExpenseTrend.yearOverYearTotalForCompleteMonths")
            : t("ExpenseTrend.yearOverYearTotalForSelectedPeriod")}
        >
          {summary.inProgressMonth ? (
            <span className="expenses-yoy-summary-scope expenses-meta">
              {t("ExpenseTrend.completeMonths")} {formatMonthRu(summary.inProgressMonth)} {t("ExpenseTrend.partialMonth3")}
            </span>
          ) : null}
          <span className="expenses-yoy-summary-item">
            <span className="expenses-yoy-dot expenses-yoy-dot-current" aria-hidden="true" />
            {t("ExpenseTrend.now")} <strong>{formatWrappableKopecks(summary.currentTotalKopecks)}</strong>
          </span>
          <span className="expenses-yoy-summary-item">
            <span className="expenses-yoy-dot expenses-yoy-dot-previous" aria-hidden="true" />
            {t("ExpenseTrend.yearAgo")} <strong>{formatWrappableKopecks(summary.previousTotalKopecks)}</strong>
          </span>
          <span className="expenses-yoy-summary-delta" data-trend={totalTrend}>
            <strong>{formatSignedKopecks(summary.totalDeltaKopecks)}</strong>
            <span>{totalPercent ?? "—"}</span>
          </span>
        </div>
      ) : null}
      <label className="expenses-field expenses-trend-picker">
        {t("ExpenseTrend.chartMonth")}
        <select value={point?.month} onChange={(event) => setInspectedMonth(event.target.value)}>
          {months.map((item) => <option key={item.month} value={item.month}>{formatMonthRu(item.month)}</option>)}
        </select>
      </label>
    </>
  );
}

export function ExpenseTrend({
  month,
  isOffline,
  onOpenMonth,
}: {
  month: string;
  isOffline: boolean;
  onOpenMonth: (month: string) => void;
}) {
  const [length, setLength] = useTabFilter("trend", 6);
  const [showYoY, setShowYoY] = useTabFilter("trendYoY", false);
  const query = useMonthlyAnalyticsQuery(month);
  const previousMonth = shiftMonthYear(month, -1);
  const previousQuery = useMonthlyAnalyticsQuery(previousMonth, showYoY);
  const previousMonths = showYoY && previousQuery.data ? previousQuery.data.months : undefined;

  return (
    <section className="expenses-panel expenses-trend" aria-labelledby="expenses-trend-heading">
      <div className="expenses-panel-head">
        <h3 id="expenses-trend-heading" className="section-title"><Icon name="chart" size={20} />{t("ExpenseTrend.spendingTrends")}</h3>
        <div className="expenses-segment" role="group" aria-label={t("ExpenseTrend.trendPeriod")}>
          {WINDOWS.map((size) => (
            <button key={size} type="button" aria-pressed={length === size} onClick={() => setLength(size)}>
              {size} {t("ExpenseTrend.months")}
            </button>
          ))}
        </div>
      </div>
      <div className="expenses-yoy-toolbar">
        <button
          type="button"
          className="expenses-control expenses-yoy-toggle"
          aria-pressed={showYoY}
          onClick={() => setShowYoY((current) => !current)}
        >
          {t("ExpenseTrend.yearOverYear")}
        </button>
        {showYoY && (!previousQuery.data || previousQuery.isError || isOffline) ? (
          previousQuery.isError || isOffline ? (
            <span className="expenses-yoy-hint expenses-meta" role="status">
              {previousQuery.data ? t("ExpenseTrend.showingSavedPreviousYear") : isOffline
                ? t("ExpenseTrend.previousYearUnavailableOffline") : t("ExpenseTrend.couldNotLoadPreviousYear")}
              {previousQuery.isError ? (
                <button
                  type="button"
                  className="expenses-control expenses-yoy-retry"
                  onClick={() => void previousQuery.refetch()}
                >
                  {t("ExpenseTrend.retry")}
                </button>
              ) : null}
            </span>
          ) : (
            <span className="expenses-yoy-hint expenses-meta" role="status">{t("ExpenseTrend.loadingPreviousYear")}</span>
          )
        ) : null}
      </div>
      {query.data && (query.isError || isOffline) && (
        <div className="expenses-notice" role="status">
          <p>{t("ExpenseTrend.showingSavedHistory")}</p>
          {query.isError && <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("ExpenseTrend.retry")}</button>}
        </div>
      )}
      {query.data ? (
        <TrendPlot
          key={`${month}:${length}`}
          months={query.data.months.slice(-length)}
          month={month}
          previousMonths={previousMonths}
          onOpenMonth={onOpenMonth}
        />
      ) : query.isError || isOffline ? (
        <div className="expenses-status" role="status">
          <p>{isOffline ? t("ExpenseTrend.expenseHistoryUnavailableOffline") : t("ExpenseTrend.couldNotLoadExpenseHistory")}</p>
          {query.isError && !isOffline ? <p>{getErrorMessage(query.error)}</p> : null}
          <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("ExpenseTrend.retry")}</button>
        </div>
      ) : (
        <p className="expenses-status" role="status">{t("ExpenseTrend.loadingExpenseHistory")}</p>
      )}
    </section>
  );
}
