import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CategorySummary, Expense, ExpenseCategory } from "@shared/types";
import { formatDateRangeRu, shiftMonth } from "../lib/date.ts";
import { useExpensesQuery } from "../lib/queries.ts";
import { getErrorMessage } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters } from "../lib/money.ts";
import { VirtualRows } from "../ui/VirtualRows.tsx";
import { formatLedgerFlow, isMoneyRefund, moneyCategories, moneyDay, moneyMonth, signedMoneyAmount } from "./MoneyData.ts";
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
  const slices = positive.map(({ category, totalKopecks }) => {
    const share = totalKopecks / sum;
    return { category, totalKopecks, share, label: moneyCategories[category].label, percent: `${Math.round(share * 100)}%` };
  });
  const description = t("Expenses.spendingBreakdown") + ". " + slices.map(({ label, percent }) => `${label} ${percent}`).join(", ");
  if (bars) return <svg className="spend-plot spend-bars" viewBox={`0 0 300 ${slices.length * 44}`} role="img" aria-label={description}>
    {slices.map(({ category, totalKopecks, label, percent }, index) => <g key={category} transform={`translate(0 ${index * 44})`}>
      <text x="0" y="16">{label}</text>
      <text textAnchor="end" x="300" y="16">{percent}</text>
      <rect y="23" width={300 * totalKopecks / positive[0]!.totalKopecks} height="10" rx="5" fill={`var(--plot-${category})`} />
    </g>)}
  </svg>;
  let offset = 0;
  return <svg className="spend-plot" viewBox="0 0 300 224" role="img" aria-label={description}>
    {slices.map(({ category, share, percent }) => {
      const start = offset;
      offset += share;
      const angle = (start + share / 2) * 2 * Math.PI - Math.PI / 2;
      const color = `var(--plot-${category})`;
      return <g key={category}>
        <circle cx="150" cy="112" r="72" pathLength="1" fill="none" stroke={color} strokeWidth="30"
              transform="rotate(-90 150 112)" strokeLinecap={share > .08 ? "round" : "butt"}
              strokeDasharray={slices.length === 1 ? undefined : (share - Math.min(share * .25, .006) - (share > .08 ? .066 : 0)) + " 1"}
              strokeDashoffset={-start - Math.min(share * .125, .003) - (share > .08 ? .033 : 0)} />
        {share >= .06 && <g transform={`translate(${142 + 72 * Math.cos(angle)} ${104 + 72 * Math.sin(angle)})`} color="var(--on-accent)">
          <Glyph name={moneyCategories[category].glyph} className="spend-symbol" />
        </g>}
        {share >= .06 && <text textAnchor="middle" x={150 + 112 * Math.cos(angle)}
          y={116 + 104 * Math.sin(angle)}>{percent}</text>}
      </g>;
    })}
  </svg>;
}

type Props = {
  month: string; today: string; currency: string; categories: CategorySummary[];
  timeline: ReactNode; metrics: ReactNode; itemsStatus: ReactNode; items?: readonly Expense[]; total: ReactNode; picker: ReactNode;
};

export function ExpenseSummary({ month, today, currency, categories, timeline, metrics, itemsStatus, items, total, picker }: Props) {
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
  const more = useRef<HTMLButtonElement>(null);
  const analytics = useRef<HTMLButtonElement>(null);
  const activeCategory = useRef<HTMLButtonElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = controls.current;
    const pane = row?.closest<HTMLElement>(".mobile-scroll");
    if (!expanded || !pane || !row) return;
    const viewport = pane.getBoundingClientRect();
    const plot = row.nextElementSibling ?? row;
    if (plot.getBoundingClientRect().bottom <= viewport.bottom) return;
    const top = analytics.current?.parentElement?.getBoundingClientRect().top ?? viewport.top;
    pane.scrollTop += Math.max(0, top - viewport.top - 8, row.getBoundingClientRect().bottom - viewport.bottom);
  }, [expanded]);
  const hasMore = !weekly && days.size > limit;
  useEffect(() => {
    const target = more.current;
    if (!target || !hasMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        observer.disconnect();
        setLimit(limit + 7);
      }
    }, { root: target.closest("#garage-content"), rootMargin: "0px 0px 160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  return <div className="spend">
    <div className="spend-heading">
      <span className="spend-month"><span aria-hidden={!!picker}>{moneyMonth(month, "heading")}</span>{picker}{picker && <Glyph name="chevron-down" className="sm" />}</span>
      <button ref={analytics} type="button" aria-expanded={expanded} aria-label={expanded ? undefined : t("ExpensesTab.expenseAnalytics")}
        onClick={() => { if (weekly) changeWeek(null); setExpanded(!expanded); }}>
        {!expanded && <Glyph name="chart" className="sm" />}
        {expanded ? t("ProgressiveOnboarding.collapse") : t("App.analytics")}
      </button>
    </div>
    {active && <button type="button" className="spend-reset"
      aria-label={t("Expenses.clearCategoryFilter", { category: moneyCategories[active.category].label })}
      onClick={() => {
        (activeCategory.current ?? analytics.current)?.focus();
        setFilter(undefined);
      }}>
      {moneyCategories[active.category].label}<Glyph name="xmark" className="sm" />
    </button>}
    {reading}
    {!expanded && !active && metrics}
    {!expanded && !active && timeline}
    {expanded && <>
      {weekly && <div className="spend-week">
        <button type="button" aria-label={t("Expenses.previousWeek")} disabled={!shiftDay(end, -7).startsWith(month)}
          onClick={() => changeWeek((week ?? 0) + 1)}><Glyph name="back" /></button>
        <span role="status">{formatDateRangeRu(start, end, Number(today.slice(0, 4)))}</span>
        <button type="button" aria-label={t("Expenses.nextWeek")} disabled={!week}
          onClick={() => changeWeek((week ?? 0) - 1)}><Glyph name="chevron-right" /></button>
      </div>}
      {waiting && (previous.isError || previous.isPaused
        ? <div role="alert">{getErrorMessage(previous.error)} <button type="button" disabled={previous.isFetching} onClick={() => void previous.refetch()}>{t("ServiceWork.retry")}</button></div>
        : items && <p role="status">{t("OverviewTab.loadingTransactions")}</p>)}
      {weekly && items && !waiting && !entries.length && <p role="status">{t("Expenses.weekEmpty")}</p>}
      <div className="spend-controls" ref={controls}>
        <div><button type="button" aria-pressed={weekly} onClick={() => changeWeek(0)}>{t("Expenses.week")}</button>
          <button type="button" aria-pressed={!weekly} onClick={() => changeWeek(null)}>{t("ExpensesTab.month")}</button>
        </div>
        {(active ? active.totalKopecks > 0 : sorted.some(bucket => bucket.totalKopecks > 0)) && <div role="group" aria-label={t("Expenses.byCategory")}>
          <button type="button" aria-pressed={!bars} onClick={() => setBars(false)}>{t("Expenses.ring")}</button>
          <button type="button" aria-pressed={bars} onClick={() => setBars(true)}>{t("Expenses.bars")}</button>
        </div>}
      </div>
      <Breakdown categories={active ? [active] : sorted} bars={bars} />
      <div className="spend-legend">{sorted.map(bucket => {
        const meta = moneyCategories[bucket.category];
        if (sorted.length === 1) return <div key={bucket.category}><span style={{ background: `var(--plot-${bucket.category})` }} />{meta.label}</div>;
        return <button key={bucket.category} type="button" aria-pressed={active?.category === bucket.category}
          ref={active?.category === bucket.category ? activeCategory : undefined}
          onClick={() => setFilter(active?.category === bucket.category ? undefined : bucket.category)}>
          <span style={{ background: `var(--plot-${bucket.category})` }} />{meta.label} <b>{money(bucket.totalKopecks)}</b>
        </button>;
      })}</div>
    </>}
    {itemsStatus}
    {Array.from(days.keys()).sort().reverse().slice(0, weekly ? 7 : limit).map(day => {
      const entries = days.get(day)!;
      return <section className="spend-day" key={day}>
        <h2>{moneyDay(day, today, day.length === 7 ? "month" : "day")}<span>{formatLedgerFlow(entries.reduce((sum, item) => sum + signedMoneyAmount(item), 0), currency)}</span></h2>
        <VirtualRows items={entries} itemKey={item => item.id} estimate={() => 66}>
          {(item, row) => {
            const meta = moneyCategories[item.category];
            return <button {...row} type="button" aria-haspopup="dialog" onClick={() => setDetail(item)}>
              <span style={{ color: meta.color }}><Glyph name={meta.glyph} /></span>
              <span><b>{item.comment.trim() || meta.label}</b><small>{[isMoneyRefund(item) && t("ExpenseRow.refund"), item.comment.trim() && meta.label, item.liters && formatLiters(item.liters)].filter(Boolean).join(" · ")}</small></span>
              <span>{formatLedgerFlow(signedMoneyAmount(item), currency)}</span>
            </button>;
          }}
        </VirtualRows>
      </section>;
    })}
    {detail && <MoneyExpenseDetails expense={detail} onClose={() => setDetail(undefined)} />}
    {hasMore && <button ref={more} type="button" className="spend-more btn-ghost" onClick={() => setLimit(limit + 7)}>{t("CarHistory.showMore")}</button>}
  </div>;
}
