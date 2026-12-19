import { t } from "../lib/i18n.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { useLayoutEffect, useRef, useState } from "react";
import { ChartIcon } from "./Icons.tsx";
import type { MonthlyExpensePoint } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { formatMonthRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatWrappableKopecks } from "../lib/money.ts";
import { useMonthlyAnalyticsQuery } from "../lib/queries.ts";
import { formatSignedKopecks, formatSignedPercent } from "../lib/stage4.ts";
import { pairYoYMonths, shiftMonthYear } from "../lib/yoy-trend.ts";
import "./ExpenseTrendYoY.css";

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

  if (maximum === 0) {
    return <p className="expenses-status" role="status">{t("За этот период расходов нет. Выберите другой месяц для сравнения.", "No expenses this period. Choose a different month.")}</p>;
  }

  return (
    <>
      {point ? (
        <div className="expenses-trend-reading">
          <span>{formatMonthRu(point.month)}</span>
          <strong className="tnum">{formatWrappableKopecks(point.totalKopecks)}</strong>
          <span className="expenses-meta tnum">{t("Операций:", "Transactions:")} {point.entryCount}</span>
          {pointPair && summary ? (
            <span className="expenses-yoy-month-delta tnum">
              {t("прошлый год:", "last year:")} {formatKopecks(pointPair.previousKopecks)} ·{" "}
              {pointPair.inProgress ? t("неполный месяц", "partial month") : pointPercent ?? "—"}
            </span>
          ) : null}
          {point.month !== month ? (
            <button
              type="button"
              className="expenses-control expenses-trend-open"
              onClick={() => onOpenMonth(point.month)}
            >
              {t("Открыть месяц", "Open month")}
            </button>
          ) : null}
        </div>
      ) : null}
      <p className="expenses-meta expenses-trend-scale">
        {t("Шкала", "Scale")}{hasNegative ? t("по модулю", "absolute") : ""}: 0 · {formatKopecks(maximum / 2)} · {formatKopecks(maximum)}
      </p>
      <ol ref={plot} className="expenses-list expenses-trend-plot" data-months={months.length}>
        {months.map((item, index) => {
          const fullMonth = formatMonthRu(item.month);
          const current = item.month === month;
          const pair = summary?.months[index];
          return (
            <li key={item.month}>
              <button
                type="button"
                aria-label={`${fullMonth}: ${formatKopecks(item.totalKopecks)}${pair ? `, год назад ${formatKopecks(pair.previousKopecks)}` : ""}${pair?.inProgress ? t(", неполный месяц", ", partial month") : ""}`}
                aria-pressed={item.month === point?.month}
                aria-current={current ? "date" : undefined}
                onClick={() => setInspectedMonth(item.month)}
              >
                <span className={pair ? "expenses-trend-mark expenses-yoy-mark" : "expenses-trend-mark"} aria-hidden="true">
                  <span
                    className="expenses-trend-bar"
                    data-negative={item.totalKopecks < 0 ? "true" : undefined}
                    data-partial={pair?.inProgress ? "true" : undefined}
                    style={{ height: `${Math.abs(item.totalKopecks) / maximum * 100}%` }}
                  />
                  {pair ? (
                    <span
                      className="expenses-yoy-previous"
                      data-negative={pair.previousKopecks < 0 ? "true" : undefined}
                      style={{ height: `${Math.abs(pair.previousKopecks) / maximum * 100}%` }}
                    />
                  ) : null}
                </span>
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
            ? t("Итог год к году за завершённые месяцы", "Year-over-year total for complete months")
            : t("Итог год к году за выбранный период", "Year-over-year total for selected period")}
        >
          {summary.inProgressMonth ? (
            <span className="expenses-yoy-summary-scope expenses-meta">
              {t("Завершённые месяцы ·", "Complete months ·")} {formatMonthRu(summary.inProgressMonth)} {t("— неполный месяц", "— partial month")}
            </span>
          ) : null}
          <span className="expenses-yoy-summary-item">
            <span className="expenses-yoy-dot expenses-yoy-dot-current" aria-hidden="true" />
            {t("Сейчас", "Now")} <strong>{formatWrappableKopecks(summary.currentTotalKopecks)}</strong>
          </span>
          <span className="expenses-yoy-summary-item">
            <span className="expenses-yoy-dot expenses-yoy-dot-previous" aria-hidden="true" />
            {t("Год назад", "Year ago")} <strong>{formatWrappableKopecks(summary.previousTotalKopecks)}</strong>
          </span>
          <span className="expenses-yoy-summary-delta" data-trend={totalTrend}>
            <strong>{formatSignedKopecks(summary.totalDeltaKopecks)}</strong>
            <span>{totalPercent ?? "—"}</span>
          </span>
        </div>
      ) : null}
      <label className="expenses-field expenses-trend-picker">
        {t("Месяц на графике", "Chart month")}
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
  const [showYoY, setShowYoY] = useState(false);
  const query = useMonthlyAnalyticsQuery(month);
  const previousMonth = shiftMonthYear(month, -1);
  const previousQuery = useMonthlyAnalyticsQuery(previousMonth, showYoY);
  const previousMonths = showYoY && previousQuery.data ? previousQuery.data.months : undefined;

  return (
    <section className="expenses-panel expenses-trend" aria-labelledby="expenses-trend-heading">
      <div className="expenses-panel-head">
        <h3 id="expenses-trend-heading" className="section-title"><ChartIcon size={20} />{t("Динамика расходов", "Spending trends")}</h3>
        <div className="expenses-segment" role="group" aria-label={t("Период динамики", "Trend period")}>
          {WINDOWS.map((size) => (
            <button key={size} type="button" aria-pressed={length === size} onClick={() => setLength(size)}>
              {size} {t("месяцев", "months")}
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
          {t("Год к году", "Year over year")}
        </button>
        {showYoY && !previousQuery.data ? (
          previousQuery.isError || isOffline ? (
            <span className="expenses-yoy-hint expenses-meta" role="status">
              {isOffline ? t("Прошлый год недоступен без сети", "Previous year unavailable offline") : t("Не удалось загрузить прошлый год", "Could not load previous year")}
              {previousQuery.isError && !isOffline ? (
                <button
                  type="button"
                  className="expenses-control expenses-yoy-retry"
                  onClick={() => void previousQuery.refetch()}
                >
                  {t("Повторить", "Retry")}
                </button>
              ) : null}
            </span>
          ) : (
            <span className="expenses-yoy-hint expenses-meta" role="status">{t("Загружаем прошлый год…", "Loading previous year…")}</span>
          )
        ) : null}
      </div>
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
          <p>{isOffline ? t("История расходов недоступна без сети", "Expense history unavailable offline") : t("Не удалось загрузить историю расходов", "Could not load expense history")}</p>
          {query.isError && !isOffline ? <p>{getErrorMessage(query.error)}</p> : null}
          <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("Повторить", "Retry")}</button>
        </div>
      ) : (
        <p className="expenses-status" role="status">{t("Загружаем историю расходов…", "Loading expense history…")}</p>
      )}
    </section>
  );
}
