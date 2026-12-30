import { useState, type ReactNode } from "react";
import type { CategorySummary, Expense, ExpenseCategory } from "@shared/types";
import { formatDateRangeRu, shiftMonth } from "../lib/date.ts";
import { useExpensesQuery } from "../lib/queries.ts";
import { getErrorMessage } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters } from "../lib/money.ts";
import { isMoneyRefund, moneyCategories, moneyDay, moneyMonth, signedMoneyAmount } from "./MoneyData.ts";
import { MoneyExpenseDetails } from "./MoneyExpenseDetails.tsx";
import { Glyph } from "./ui.tsx";
import "./ExpenseSummary.css";

function shiftDay(iso: string, days: number) {
  const date = new Date(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weeklyCategories(items: Expense[]) {
  const buckets = new Map<ExpenseCategory, CategorySummary>();
  for (const item of items) {
    const bucket = buckets.get(item.category) ?? { category: item.category, count: 0, totalKopecks: 0, sharePercent: 0 };
    bucket.count++;
    bucket.totalKopecks += signedMoneyAmount(item);
    buckets.set(item.category, bucket);
  }
  return Array.from(buckets.values());
}

function Breakdown({ categories, bars = false }: { categories: CategorySummary[]; bars?: boolean }) {
  const positive = categories.filter(item => item.totalKopecks > 0);
  const sum = positive.reduce((value, item) => value + item.totalKopecks, 0);
  if (!sum) return null;
  let offset = 0;
  return <svg className="spend-plot" viewBox="0 0 300 212" aria-hidden="true">
    {positive.map(({ category, totalKopecks }, index) => {
      const share = totalKopecks / sum;
      const start = offset;
      offset += share;
      const angle = (start + share / 2) * 2 * Math.PI - Math.PI / 2;
      const slot = 260 / positive.length;
      const x = 20 + (index + .5) * slot;
      const height = totalKopecks / positive[0]!.totalKopecks * 144;
      const color = moneyCategories[category].color;
      return <g key={category}>
        {bars ? <rect x={x - 14} y={185 - height} width="28" height={height} rx="6" fill={color} />
          : <circle cx="150" cy="106" r="68" pathLength="1" fill="none" stroke={color} strokeWidth="25"
              transform="rotate(-90 150 106)" strokeDasharray={share + " 1"} strokeDashoffset={-start} />}
        {!bars && share >= .06 && <g transform={`translate(${142 + 68 * Math.cos(angle)} ${98 + 68 * Math.sin(angle)})`} color="var(--on-accent)">
          <Glyph name={moneyCategories[category].glyph} className="spend-symbol" />
        </g>}
        {(bars || share >= .06) && <text textAnchor="middle" x={bars ? x : 150 + 110 * Math.cos(angle)}
          y={bars ? 174 - height : 110 + 96 * Math.sin(angle)}>{Math.round(share * 100)}%</text>}
      </g>;
    })}
  </svg>;
}

type Props = {
  month: string; today: string; currency: string; categories: CategorySummary[];
  itemsStatus: ReactNode; items?: readonly Expense[]; count: number; total: ReactNode; picker: ReactNode;
  openJournal: (category?: ExpenseCategory) => void;
  openYear: () => void;
};

export function ExpenseSummary({ month, today, currency, categories, itemsStatus, items, count, total, picker, openJournal, openYear }: Props) {
  const [detail, setDetail] = useState<Expense>();
  const [expanded, setExpanded] = useState(false);
  const [bars, setBars] = useState(false);
  const [filter, setFilter] = useState<ExpenseCategory>();
  const [week, setWeek] = useState<number | null>(null);
  const weekly = week !== null;
  const last = today.startsWith(month) ? today : shiftDay(shiftMonth(month, 1) + "-01", -1);
  const end = shiftDay(last, -7 * (week ?? 0));
  const start = shiftDay(end, -6);
  const adjacent = weekly && !start.startsWith(month);
  const previous = useExpensesQuery(shiftMonth(month, -1), adjacent);
  const waiting = adjacent && (!previous.data || previous.isPlaceholderData);
  const entries = weekly && items && !waiting
    ? [...items, ...(adjacent ? previous.data?.items ?? [] : [])].filter(item =>
        item.datePrecision !== "month" && item.date >= start && item.date <= end)
    : [];
  const sorted = (weekly ? weeklyCategories(entries) : [...categories]).sort((a, b) => b.totalKopecks - a.totalKopecks);
  const money = (value: number) => formatKopecks(value, { currency });
  const active = sorted.find(item => item.category === filter);
  const subtotal = active?.totalKopecks ?? (weekly ? entries.reduce((sum, item) => sum + signedMoneyAmount(item), 0) : null);
  const reading = weekly && (waiting || !items) ? null : subtotal !== null
    ? <div className="mobile-month-total"><strong>{money(subtotal)}</strong></div> : total;
  function changeWeek(value: number | null) {
    setWeek(value);
    setLimit(3);
    setFilter(undefined);
  }
  const [limit, setLimit] = useState(3);
  const days = new Map<string, Expense[]>();
  for (const item of weekly ? entries : items ?? []) {
    if (active && item.category !== active.category) continue;
    const day = item.datePrecision === "month" ? item.date.slice(0, 7) : item.date;
    const group = days.get(day);
    if (group) group.push(item);
    else days.set(day, [item]);
  }
  return <div className="spend">
    <div className="spend-filters">
      <span className="spend-month"><span aria-hidden={!!picker}>{moneyMonth(month, "heading")}</span>{picker}{picker && <Glyph name="chevron-down" className="sm" />}</span>
      {active ? <button type="button" onClick={() => setFilter(undefined)}>{moneyCategories[active.category].label}<Glyph name="xmark" className="sm" /></button>
        : <label>{t("Journal.allCategories")}<Glyph name="chevron-down" className="sm" />
          <select aria-label={t("Journal.operationCategory")} value="" onChange={event => setFilter(sorted.find(item => item.category === event.target.value)?.category)}>
            <option value="">{t("Journal.allCategories")}</option>
            {sorted.map(({ category }) => <option key={category} value={category}>{moneyCategories[category].label}</option>)}
          </select>
        </label>}
    </div>
    {!expanded ? <div className="spend-cards">
      <button type="button" aria-expanded="false" onClick={() => setExpanded(true)}>{reading}<span>{t("Expenses.expenses")}</span></button>
      <button type="button" onClick={() => openJournal(active?.category)}><strong>{active?.count ?? count}</strong><span>{t("Journal.operations")}</span></button>
      <button type="button" aria-expanded="false" onClick={() => setExpanded(true)}><strong>{t("ExpensesTab.expenseAnalytics")}</strong>
        <Breakdown categories={sorted} />
      </button>
    </div> : <>
      <div className="spend-heading">{reading}<button type="button" aria-expanded="true" onClick={() => { if (weekly) changeWeek(null); setExpanded(false); }}>{t("ProgressiveOnboarding.collapse")}</button></div>
      {weekly && <div className="spend-week">
        <button type="button" aria-label={t("Expenses.previousWeek")} disabled={!shiftDay(end, -7).startsWith(month)}
          onClick={() => changeWeek((week ?? 0) + 1)}><Glyph name="back" /></button>
        <span role="status">{formatDateRangeRu(start, end, Number(today.slice(0, 4)))}</span>
        <button type="button" aria-label={t("Expenses.nextWeek")} disabled={!week}
          onClick={() => changeWeek((week ?? 0) - 1)}><Glyph name="chevron-right" /></button>
      </div>}
      {waiting && (previous.isError || previous.isPaused
        ? <div role="alert">{getErrorMessage(previous.error)} <button type="button" disabled={previous.isFetching} onClick={() => void previous.refetch()}>{t("ServiceWork.retry")}</button></div>
        : <p role="status">{t("Journal.loadingOperations")}</p>)}
      {weekly && items && !waiting && !entries.length && <p role="status">{t("Expenses.weekEmpty")}</p>}
      <Breakdown categories={active ? [active] : sorted} bars={bars} />
      <div className="spend-controls">
        <div><button type="button" aria-pressed={weekly} onClick={() => changeWeek(0)}>{t("Expenses.week")}</button>
          <button type="button" aria-pressed={!weekly} onClick={() => changeWeek(null)}>{t("ExpensesTab.month")}</button>
          <button type="button" aria-haspopup="dialog" onClick={openYear}>{t("ExpensesTab.year")}</button></div>
        <div><button type="button" aria-pressed={!bars} aria-label={t("Expenses.byCategory")} onClick={() => setBars(false)}><i /></button>
          <button type="button" aria-pressed={bars} aria-label={t("Expenses.trends")} onClick={() => setBars(true)}><Glyph name="chart" /></button></div>
      </div>
      <div className="spend-legend">{sorted.map(bucket => {
        const meta = moneyCategories[bucket.category];
        return <button key={bucket.category} type="button" aria-pressed={active?.category === bucket.category}
          style={{ backgroundColor: `color-mix(in srgb, ${meta.color} 12%, transparent)` }}
          onClick={() => setFilter(active?.category === bucket.category ? undefined : bucket.category)}>
          <span style={{ background: meta.color }}><Glyph name={meta.glyph} className="sm" /></span>{meta.label} {money(bucket.totalKopecks)}

        </button>;
      })}</div>
    </>}
    {itemsStatus}
    {Array.from(days.keys()).sort().reverse().slice(0, weekly ? 7 : limit).map(day => {
      const entries = days.get(day)!;
      return <section className="spend-day" key={day}>
        <h2>{moneyDay(day, today, day.length === 7 ? "month" : "day")}<span>{money(-entries.reduce((sum, item) => sum + signedMoneyAmount(item), 0))}</span></h2>
        {entries.map(item => {
          const meta = moneyCategories[item.category];
          return <button type="button" key={item.id} aria-haspopup="dialog" onClick={() => setDetail(item)}>
            <span style={{ background: meta.color }}><Glyph name={meta.glyph} /></span>
            <span><b>{item.comment.trim() || meta.label}</b><small>{[isMoneyRefund(item) && t("ExpenseRow.refund"), item.comment.trim() && meta.label, item.liters && formatLiters(item.liters)].filter(Boolean).join(" · ")}</small></span>
            <span>{money(-signedMoneyAmount(item))}</span>
          </button>;
        })}
      </section>;
    })}
    {detail && <MoneyExpenseDetails expense={detail} onClose={() => setDetail(undefined)} />}
    {!weekly && days.size > limit && <button type="button" className="btn-ghost" onClick={() => setLimit(limit + 7)}>{t("CarHistory.showMore")}</button>}
  </div>;
}
