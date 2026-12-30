import "../styles/records.css";
import "../styles/secondary.css";
import { prefersReducedMotion } from "../lib/motion.ts";
import { AnimatedMoney } from "../ui/Number.tsx";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useState, useRef, useLayoutEffect, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import type { Expense, ExpenseTemplate, MonthlyExpensePoint } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { displayCarName } from "../lib/car-name.ts";
import { locale, t } from "../lib/i18n.ts";
import { resolveOnboardingRole, type OnboardingRole } from "../lib/onboarding.ts";
import { selectionHaptic } from "../lib/telegram.ts";
import { currentMonthIso, formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { useCarPassportQuery, useExpenseHistoryQuery, useMarketQuery, useMonthlyAnalyticsQuery, useOdometerQuery, useSummaryQuery, useTemplatesQuery } from "../lib/queries.ts";
import { distanceFactor, regional, volumeFactor } from "../lib/regional.ts";
import { AccountingGapBanner } from "../components/AccountingGapBanner.tsx";
import { HomeReserve } from "./HomeReserve.tsx";
import { hasFreshMileage } from "./ServiceData.ts";
import { Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { useHorizontalSwipe } from "./useHorizontalSwipe.ts";
import { PendingDraftsQueue } from "./PendingDraftsQueue.tsx";
import { type MobileWorkspace, useMobile } from "./context.ts";
import {
  buildEmptyExpenseTemplates,
  latestOtherMonth,
  resolveExpensesEmptyActions,
  resolveExpensesEmptyState,
} from "./empty-states.ts";
import { isMoneyRefund, moneyCategories, moneyMonth } from "./MoneyData.ts";
import "./Money.css";
import { ExpenseSummary } from "./ExpenseSummary.tsx";

const MonthlyReportPanel = lazy(() => import("../components/MonthlyReportPanel.tsx").then(m => ({ default: m.MonthlyReportPanel })));

const OwnershipCostView = lazy(() => import("../components/OwnershipCostView.tsx").then(m => ({ default: m.OwnershipCostView })));

const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const axisLabel = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 2 });
const categoryOrder = ["fuel", "insurance", "wash", "parking", "service", "tires", "other"] as const;
const perDistance = t(regional.distance === "mi" ? "На милю" : "На километр", regional.distance === "mi" ? "Per mile" : "Per kilometre");
const perVolume = regional.volume === "l" ? t("Expenses.perLitre") : t("Expenses.perGallon");
const loading = t("Expenses.loadingExpenses");

function expenseMonths(months: string[], year: string) {
  const names = new Intl.DateTimeFormat(locale, { month: "long" });
  const label = (month: string) => names.format(new Date(month + "-01T12:00:00"));
  const selected = months.filter(month => month.startsWith(year + "-")).sort();
  const ranges: string[] = [];
  for (let i = 0; i < selected.length; i++) {
    const start = selected[i]!;
    while (i + 1 < selected.length && Number(selected[i + 1]!.slice(5)) === Number(selected[i]!.slice(5)) + 1) i++;
    ranges.push(start === selected[i] ? label(start) : label(start) + " – " + label(selected[i]!));
  }
  return ranges.join(", ");
}

const annualRow = "flex justify-between gap-3 py-2.5 [border-top:1px_solid_var(--line)]";
const annualValue = "font-[number:var(--weight-semibold)] text-right wrap-anywhere max-w-[60%]";

function AnnualSheet({ month, onClose }: { month: string; onClose: () => void }) {
  const mobile = useMobile();
  const { car } = mobile;
  const { currency } = useCarScope();
  const query = useSummaryQuery(month, true, "year");
  const report = query.data;
  const km = report?.distanceKm;
  const unitCost = report && km != null && km > 0 ? report.totalKopecks * distanceFactor / km : null;
  const cost = unitCost == null ? null : Math.round(unitCost);
  const hasDistance = km != null && km > 0;
  // The odometer displays whole kilometres or tenths of a mile.
  const exactDistance = hasDistance && Number.isInteger(km * (regional.distance === "mi" ? 10 : 1) / distanceFactor);
  const year = month.slice(0, 4);
  const period = report && expenseMonths(report.availableMonths, year);
  return <MobileSheet title={`${t("Expenses.annualReport")} ${year}`} sub={displayCarName(car.name)} onClose={onClose}>
    {report ? <div className="mobile-info text-label-copy leading-[1.45]">
      <p className="annual-period">{period ? <>{t("Expenses.monthsWithExpenses")} · {period}</> : t("Expenses.noExpensesThisYear")}</p>
      <dl className="mt-4">
        <div className={annualRow}><dt className="text-secondary">{t("Expenses.expenses")}</dt><dd className={annualValue}>{formatKopecks(report.totalKopecks, { currency })}</dd></div>
        {hasDistance && <div className={annualRow}><dt className="text-secondary">{t("Expenses.distance")}</dt><dd className={annualValue}>{formatOdometerKm(km)}</dd></div>}
        {cost != null && <div className={annualRow}><dt className="text-secondary">{perDistance}</dt><dd className={annualValue}>{formatKopecks(cost, { currency, alwaysShowKopecks: true })}</dd></div>}
      </dl>
      {hasDistance && cost != null ? <details className="annual-cost-details">
        <summary>{t("Expenses.howTheCostIsCalculated")}</summary>
        <p className="tnum">{formatKopecks(report.totalKopecks, { currency })} ÷ {formatOdometerKm(km)} {exactDistance && cost === unitCost ? "=" : "≈"} {formatKopecks(cost, { currency, alwaysShowKopecks: true })}</p>
      </details> : <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="m-0">{t("Expenses.recordMileageToCalculateCostPerDistance")}</p>
        {!mobile.readOnly && <button type="button" className="btn-ghost min-h-tap" onClick={() => { onClose(); mobile.sheets.handleOpenCarSheet("odometer"); }}>{t("Home.setMileage")}</button>}
      </div>}
    </div> : query.isError || query.isPaused ? <MoneyLoadError error={query.error} retrying={query.isFetching} retry={() => void query.refetch()} /> : <p className="mobile-empty" role="status">{loading}</p>}
  </MobileSheet>;
}

function MoneyLoadError({ error, offline, retrying, retry }: { error: unknown; offline?: boolean; retrying?: boolean; retry: () => void }) {
  return <div className="mobile-empty">
    <p role={offline ? "status" : "alert"}>{offline ? t("Expenses.offlineUnavailable") : error ? getErrorMessage(error) : t("Expenses.noInternetConnection")}</p>
    <button type="button" className="mobile-text-button" disabled={retrying} aria-busy={retrying || undefined} onClick={retry}>{t("Expenses.retry")}</button>
  </div>;
}

const ExpenseTimeline = memo(function ExpenseTimeline({ points, month, currency, onOpenMonth }: {
  points: MonthlyExpensePoint[];
  month: string;
  currency: string;
  onOpenMonth: (month: string) => void;
}) {
  const [selected, setSelected] = useState(month);
  const [preview, setPreview] = useState<string | null>(null);
  const pointer = useRef<number | null>(null);
  const plotRect = useRef<DOMRect | null>(null);
  const previewedMonth = useRef<string | null>(null);
  const active = points.find(point => point.month === (preview ?? selected)) ?? points.at(-1);

  function periodAt(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = plotRect.current ?? event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientX - left) / width * points.length);
    return points[Math.max(0, Math.min(index, points.length - 1))]?.month ?? month;
  }

  function previewPeriod(period: string, haptic: boolean) {
    if (previewedMonth.current !== period) {
      previewedMonth.current = period;
      if (haptic) selectionHaptic();
    }
    setPreview(period);
  }

  function cancelPreview() {
    pointer.current = null;
    plotRect.current = null;
    previewedMonth.current = null;
    setPreview(null);
  }

  let peak = 0;
  let floor = 0;
  let total = 0;
  for (const point of points) {
    const value = point.totalKopecks;
    peak = Math.max(peak, value);
    floor = Math.min(floor, value);
    total += value;
  }
  const magnitude = Math.max(peak, -floor) / 100;
  const step = Math.max(magnitude >= 1000 ? 2000 : .02, 10 ** Math.floor(Math.log10(magnitude)) / 5);
  const max = Math.ceil(peak / 100 / step) * step || (floor === 0 ? step : 0);
  const min = Math.floor(floor / 100 / step) * step;
  const range = max - min;
  const money = (value: number) => formatKopecks(value, { currency });
  return <>
    {active && <div className="chart-readout mt-2">
      <span className="sr-only" aria-live="polite" aria-atomic="true">{moneyMonth(active.month, "heading")}: {money(active.totalKopecks)}</span>
      <button type="button" className="chart-open-month grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 min-h-tap max-w-full"
        aria-description={t("Expenses.openMonth")}
        aria-label={`${moneyMonth(active.month, "heading")}, ${money(active.totalKopecks)}`}
        onClick={() => onOpenMonth(active.month)}>
        <span><span>{moneyMonth(active.month, "heading")}</span><strong>{money(active.totalKopecks)}</strong></span>
        <Glyph name="chevron-right" className="sm" />
      </button>
    </div>}
    <div className="chart-wrap" role="group" aria-label={t("Expenses.expensesOverSevenMonths")}>
      <div className="chart-y" aria-hidden="true"><span>{axisLabel.format(max)}</span><span>{axisLabel.format((max + min) / 2)}</span><span>{axisLabel.format(min)}</span></div>
      <div className="chart-plot" data-refund-range={floor < 0 || undefined}
        style={{ "--money-baseline": `${max / range * 100}%` } as CSSProperties}
        onPointerDown={event => {
          if (!event.isPrimary) { cancelPreview(); return; }
          if (event.pointerType === "touch" && event.currentTarget.closest("[data-swipe]")) return;
          if (event.button !== 0 || event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
          pointer.current = event.pointerId;
          plotRect.current = event.currentTarget.getBoundingClientRect();
          event.currentTarget.setPointerCapture(event.pointerId);
          previewPeriod(periodAt(event), true);
        }}
        onPointerMove={event => {
          if (pointer.current === event.pointerId) {
            previewPeriod(periodAt(event), true);
          } else if (event.pointerType === "mouse" && !event.buttons) {
            previewedMonth.current = null;
            setPreview(periodAt(event));
          }
        }}
        onPointerUp={event => {
          if (pointer.current !== event.pointerId) return;
          setSelected(periodAt(event));
          cancelPreview();
        }}
        onPointerCancel={cancelPreview}
        onLostPointerCapture={event => {
          if (event.target === event.currentTarget) cancelPreview();
        }}
        onPointerLeave={() => { if (pointer.current === null) { previewedMonth.current = null; setPreview(null); } }}>
        <div className="chart-grid-lines" aria-hidden="true"><i /><i /><i /></div>
        {points.map(({ month: period, totalKopecks }, index) => <button type="button" key={period}
          className={`chart-col${period === active?.month ? " cur" : ""}`}
          aria-pressed={period === selected} aria-label={`${moneyMonth(period)}: ${money(totalKopecks)}`}
          tabIndex={period === selected ? 0 : -1}
          onClick={() => { setPreview(null); setSelected(period); }}
          onKeyDown={event => {
            const next = event.key === "ArrowLeft" ? index - 1 : event.key === "ArrowRight" ? index + 1
              : event.key === "Home" ? 0 : event.key === "End" ? points.length - 1 : null;
            if (next == null) return;
            event.preventDefault();
            const point = points[next];
            if (!point) return;
            setPreview(null);
            setSelected(point.month);
            event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus({ preventScroll: true });
          }}>
          <span className="chart-bar" data-grow-y="" data-negative={totalKopecks < 0 || undefined}
            style={{ "--delay": index * 35 + "ms", "--h": Math.abs(totalKopecks) / 100 / range * 100 } as CSSProperties} />
          <span className="chart-month" aria-hidden="true">{moneyMonth(period, "short")}</span>
        </button>)}
      </div>
    </div>
    <div className="chart-foot"><span>{t("Expenses.averageOver7Months")}</span><b>{money(Math.round(total / points.length))}</b></div>
  </>;
});

function OwnershipCostSheet({ month, onClose }: { month: string; onClose: () => void }) {
  const { car, user, forms, isOnline } = useMobile();
  const summary = useSummaryQuery(month);
  const market = useMarketQuery();
  const passport = useCarPassportQuery(isOnline);
  const report = summary.data?.month === month ? summary.data : undefined;
  return <MobileSheet title={t("ExpensesTab.ownershipCost")} sub={moneyMonth(month)} onClose={onClose}>
    {!report && (summary.isError || summary.isPaused) ? <MoneyLoadError error={summary.error} offline={!isOnline} retry={() => void summary.refetch()} />
      : !report ? <p role="status">{loading}</p>
      : <Suspense fallback={<p role="status">{loading}</p>}>
        <OwnershipCostView cost={report.ownershipCost} watch={market.data?.watch} serverForecast={report.forecast}
          onOpenMaintenanceItem={item => { onClose(); forms.openMaintenanceItem(item); }}
          carId={car.id} carSpec={car.spec} engineSpec={passport.data?.engine}
          cityCode={user.cityCode || user.suggestedCityCode} fuelStats={car.fuelStats} isOffline={!isOnline} />
      </Suspense>}
  </MobileSheet>;
}

function AnalyticsTools({ onClose, onOpenOwnershipCost, month }: { onClose: () => void; onOpenOwnershipCost: () => void; month: string }) {
  const { forms, openBank, openCsvImport } = useMobile();
  const forecast = useSummaryQuery(currentMonthIso()).data?.forecast;
  const forecastPeriod = forecast
    ? `${formatDateRu(forecast.asOf)} — ${formatDateRu(forecast.until, Number(forecast.asOf.slice(0, 4)))}`
    : `3 ${t("Forecast.mo")}`;
  const files = [
    { title: t("Expenses.bankStatementReconciliation"), icon: "receipt", run: openBank, hint: t("Expenses.compareTheBankStatementWithYourJournalTo") },
    { title: t("Expenses.importSpreadsheet"), icon: "upload", run: openCsvImport, hint: t("Expenses.addSpreadsheetEntriesToTheJournal") },
  ];
  return <MobileSheet title={t("Expenses.analyticsAndStatements")} onClose={onClose}>
    <div className="car-actions money-analysis">
      <h3>{t("Expenses.reports")}</h3>
      <button className="auto-row" type="button" onClick={() => { onClose(); onOpenOwnershipCost(); }}>
        <Glyph name="chart" /><span>{t("ExpensesTab.ownershipCost")}<small>{moneyMonth(month, "heading")}</small></span><Glyph name="chevron-right" className="sm" />
      </button>
      <button className="auto-row" type="button" onClick={() => { onClose(); forms.openMaintenanceSheet({ kind: "ownership", section: "forecast", forecast }); }}>
        <Glyph name="calendar" /><span>{t("Service.serviceForecast")}<small>{forecastPeriod}</small></span><Glyph name="chevron-right" className="sm" />
      </button>
      {(openBank || openCsvImport) && <h3>{t("Expenses.files")}</h3>}
      {files.map(({ title, icon, run, hint }) => run && <button className="auto-row" type="button" key={title} onClick={() => { onClose(); run(); }}>
        <Glyph name={icon} /><span>{title}<small>{hint}</small></span><Glyph name="chevron-right" className="sm" />
      </button>)}
    </div>
  </MobileSheet>;
}

export default function Expenses() {
  const {
    selectedCar, car, journal, journalMemory, maintenance, forms, sheets, back, openSearch,
    openJournal, openExpense, readOnly, canAddExpense, manageCar, isArchived, isOnline, platform,
    openExpenseCategory, openExpenseTemplate, openReceipt, openBank, openCsvImport, openLastOrder,
  } = useMobile();
  const role = resolveOnboardingRole({
    manageCar,
    editor: selectedCar.accessRole === "editor",
    readOnly,
    archived: isArchived,
  });
  const openExpenseSource = useCallback((id: number) => {
    openJournal();
    journal.setLinkedExpenseId(id);
  }, [openJournal, journal.setLinkedExpenseId]);
  const maintenanceItems = maintenance.maintenanceQuery.data?.items;
  const openMaintenanceSource = useCallback((id: number) => {
    const item = maintenanceItems?.find(entry => entry.id === id);
    if (item) forms.openMaintenanceItem(item);
  }, [maintenanceItems, forms.openMaintenanceItem]);
  const hasMileage = car.odometerKm > 0 || car.odometerUpdatedAt != null;
  const staleMileage = !hasFreshMileage(car.odometerUpdatedAt);
  const openOdometer = useCallback(() => sheets.handleOpenCarSheet("odometer"), [sheets.handleOpenCarSheet]);
  const addExpense = useCallback(() => openExpense(), [openExpense]);
  const openJournalMonth = useCallback((nextMonth: string) => {
    journal.setMonth(nextMonth);
    journalMemory.period = nextMonth;
    openJournal();
  }, [journal.setMonth, journalMemory, openJournal]);
  return <ExpenseOverview back={back} openSearch={openSearch} carId={selectedCar.id} month={journal.month} overviewMonth={journal.overviewMonth}
    itemsStatus={platform === "mobile" && !journal.expensesQuery.data && (journal.expensesQuery.isError || journal.expensesQuery.isPaused
      ? <MoneyLoadError error={journal.expensesQuery.error} offline={!isOnline} retrying={journal.expensesQuery.isFetching} retry={() => void journal.expensesQuery.refetch()} />
      : <p role="status">{t("Journal.loadingOperations")}</p>)}
    items={journal.expensesQuery.isPlaceholderData ? undefined : journal.expensesQuery.data?.items}
    templates={journal.templatesQuery.data?.items}
    setMonth={journal.setMonth} openJournalMonth={openJournalMonth} role={role} isArchived={isArchived} isOnline={isOnline} compact={platform === "mobile"}
    hasMileage={hasMileage} staleMileage={staleMileage} onOpenOdometer={openOdometer}
    onOpenExpense={openExpenseSource} onOpenMaintenanceItem={openMaintenanceSource}
    onAddExpense={canAddExpense && !isArchived ? addExpense : undefined}
    openJournal={openJournal}
    openExpenseCategory={openExpenseCategory} openExpenseTemplate={openExpenseTemplate}
    openReceipt={openReceipt} openBank={openBank} openCsvImport={openCsvImport} openLastOrder={openLastOrder} />;
}

type OverviewProps = Pick<MobileWorkspace,
  "back" | "openSearch" | "openJournal" | "openExpenseCategory" | "openExpenseTemplate" | "openReceipt" | "openBank" | "openCsvImport" | "openLastOrder"
> & {
  carId: number;
  itemsStatus: ReactNode;
  items?: readonly Expense[];
  templates?: readonly ExpenseTemplate[];
  month: string;
  overviewMonth: string;
  setMonth: (month: string) => void;
  openJournalMonth: (month: string) => void;
  role: OnboardingRole;
  isArchived: boolean;
  isOnline: boolean;
  compact: boolean;
  hasMileage: boolean;
  staleMileage: boolean;
  onOpenOdometer: () => void;
  onOpenExpense: (id: number) => void;
  onOpenMaintenanceItem: (id: number) => void;
  onAddExpense?: () => void;
};

// Avoid competing with the tab transition for layout and the first queries.
function ReportSection({ children }: { children: ReactNode }) {
  const section = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(prefersReducedMotion);
  useEffect(() => {
    if (ready) return;
    let active = true;
    const frame = requestAnimationFrame(() => {
      const page = section.current?.closest(".m-view");
      const animations = page?.getAnimations().filter(a => a.playState === "running" &&
        a.effect?.getComputedTiming().iterations === 1) ?? [];
      void Promise.allSettled(animations.map(a => a.finished)).then(() => {
        if (active) setReady(true);
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [ready]);
  const pending = <p role="status">{loading}</p>;
  return <section ref={section} className="auto-section mobile-monthly-report">
    <Suspense fallback={pending}>{ready ? children : pending}</Suspense>
  </section>;
}

// Keep the report mounted without redrawing it when a sheet opens over it.
const ExpenseOverview = memo(function ExpenseOverview({
  back, openSearch, carId, month, overviewMonth, itemsStatus, items, templates, setMonth, openJournalMonth, role, isArchived, isOnline, compact,
  hasMileage, staleMileage, onOpenOdometer, onOpenExpense, onOpenMaintenanceItem, onAddExpense,
  openJournal, openExpenseCategory, openExpenseTemplate, openReceipt, openBank, openCsvImport, openLastOrder,
}: OverviewProps) {
  const { currency } = useCarScope();
  const [tools, setTools] = useState<"analytics" | "ownership" | null>(null);
  const previousMonth = useRef(month);
  const totalBlock = useRef<HTMLDivElement>(null);
  const query = useSummaryQuery(month);
  const reserveTemplates = useTemplatesQuery(true);
  const history = useExpenseHistoryQuery(true);
  const odometer = useOdometerQuery(true);
  const today = todayIso();
  const periods = [...new Set([overviewMonth, ...(query.data?.availableMonths ?? []), month])].sort().reverse();
  function changePeriod(step: number) {
    const next = periods[periods.indexOf(month) - step];
    if (!next || query.isPlaceholderData) return false;
    selectionHaptic();
    setMonth(next);
  }
  const monthSwipe = useHorizontalSwipe(compact, changePeriod, true);
  const summary = query.data?.month === month ? query.data : undefined;
  useLayoutEffect(() => {
    if (!summary) return;
    const previous = previousMonth.current;
    previousMonth.current = month;
    if (previous === month || prefersReducedMotion()) return;
    const animation = totalBlock.current?.firstElementChild?.animate([
      { opacity: 0, transform: month > previous ? "translateX(16px)" : "translateX(-16px)" },
      { opacity: 1, transform: "none" },
    ], { duration: 220, easing: "ease-out" });
    return () => animation?.cancel();
  }, [month, summary]);
  const analytics = useMonthlyAnalyticsQuery(month);
  const months = useMemo(() => analytics.data?.months.slice(-7), [analytics.data?.months]);
  const total = summary?.overviewTotalKopecks ?? summary?.totalKopecks ?? 0;
  const previous = months?.at(-2)?.totalKopecks;
  const comparison = summary && previous != null && previous > 0
    ? Math.round((total - previous) / previous * 1000) / 10 : null;
  const money = (amount: number, fraction = false) => formatKopecks(amount, { currency, alwaysShowKopecks: fraction });
  const [report, setReport] = useState(false);
  const hasChart = months?.some(point => point.entryCount > 0 || point.totalKopecks !== 0);
  const hasHistory = Boolean(summary?.availableMonths.length || hasChart);
  const canWrite = role !== "guest";
  const emptyState = resolveExpensesEmptyState({
    hasSummary: Boolean(summary),
    entryCount: summary?.entryCount ?? 0,
    hasRecentExpenses: Boolean(summary?.recentExpenses?.length),
    isError: query.isError,
    isPaused: query.isPaused,
    isOnline,
    canWrite,
    hasHistory,
  });
  const emptyActions = resolveExpensesEmptyActions({ role, isOnline, currency });
  const quickTemplates = useMemo(() => buildEmptyExpenseTemplates(templates), [templates]);
  const latestMonth = latestOtherMonth(summary?.availableMonths, month);
  const categories = summary?.byCategory.filter(category => category.count > 0)
    .sort((left, right) => categoryOrder.indexOf(left.category) - categoryOrder.indexOf(right.category)) ?? [];
  const positives = categories.filter(category => category.totalKopecks > 0);
  // Don't represent refund buckets as positive widths, even when net spending is negative.
  const positiveTotal = positives.reduce((total, category) => total + category.totalKopecks, 0);
  const km = summary?.distanceKm;
  const distanceCost = summary && km != null && km > 0 ? Math.round(total * distanceFactor / km) : null;
  const liters = summary?.totalLiters ?? 0;
  let volumeCost: number | null = null;
  if (liters > 0 && items) {
    let volumeMl = 0;
    let cost = 0;
    for (const item of items) {
      if (item.category === "fuel" && !isMoneyRefund(item) && item.liters != null && item.liters > 0) {
        volumeMl += Math.round(item.liters * 1000);
        cost += item.amountKopecks;
      }
    }
    if (volumeMl > 0) volumeCost = Math.round(cost * 1000 * volumeFactor / volumeMl);
  }

  const picker = periods.length > 1 && <select className="expense-month" data-swipeable="" aria-label={t("ExpensesTab.month")} value={month}
    onChange={event => setMonth(event.target.value)}>
    {periods.map(period => <option key={period} value={period}>{moneyMonth(period, compact ? "heading" : undefined)}</option>)}
  </select>;
  const showSummary = compact && emptyState === null && summary;
  const reading = <div className="mobile-month-total">
    <strong><AnimatedMoney kopecks={total} currency={currency} /></strong>
    {comparison != null && <p>{comparison === 0 ? t("Expenses.noChange") : `${comparison < 0 ? "↓" : "↑"} ${percent.format(Math.abs(comparison))}%`} <span>{t("Expenses.fromLastMonth")}</span></p>}
  </div>;
  return <>
    {showSummary ? <header className="spend-header">
      <button type="button" aria-label={t("ui.back")} onClick={back}><Glyph name="back" /></button>
      <h1>{t("Expenses.expenses")}</h1>
      <button type="button" aria-label={t("WorkspaceChrome.searchTheApp")} onClick={openSearch}><Glyph name="search" /></button>
    </header> : <MobileHead title={t("Expenses.expenses")} sub={compact && picker
      ? <span className="month-picker-label"><span aria-hidden="true">{moneyMonth(month, "heading")}</span>{picker}<Glyph name="chevron-down" className="sm" /></span>
      : moneyMonth(month, "heading")}
      onSwipe={compact ? changePeriod : undefined} />}
    <div className="money-overview">
      <PendingDraftsQueue />
      <div className="money-overview-summary" {...monthSwipe}>
        {!compact && picker}
        <div className="money-overview-total" ref={totalBlock}>
          {emptyState === "offline" ? <MoneyLoadError error={query.error} offline retry={() => void query.refetch()} />
            : emptyState === "error" ? <MoneyLoadError error={query.error} retry={() => void query.refetch()} />
            : emptyState === "loading" ? <p className="mobile-empty" role="status">{loading}</p>
            : showSummary ? <ExpenseSummary key={carId + ":" + month} month={month} today={today} currency={currency}
                categories={categories} count={showSummary.entryCount} items={items} itemsStatus={itemsStatus} total={reading} picker={picker}
                openJournal={openJournal} openYear={() => setReport(true)} />
            : emptyState === null && summary ? reading : <div className="mobile-empty money-empty-card grid gap-2 justify-items-start text-start" data-empty-state={emptyState ?? undefined}>
              <strong>{t("Expenses.noExpensesThisMonthYet")}</strong>
              {emptyState === "readonly" ? (
                <>
                  <p role="status">{isArchived ? t("Expenses.archivedEmptyHint") : onAddExpense ? t("Home.fuelOnlyEmptyHint") : t("Expenses.readOnlyEmptyHint")}</p>
                  {latestMonth && (
                    <div className="money-empty-actions flex flex-wrap gap-2">
                      <button type="button" className="btn-ghost" onClick={() => setMonth(latestMonth)}>
                        {t("Expenses.openLatestMonth", { month: moneyMonth(latestMonth, "heading") })}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <p>{emptyState === "empty_month" ? t("Expenses.emptyMonthHint") : t("Expenses.firstRunHint")}</p>
                  {emptyState === "empty_month" && latestMonth && (
                    <div className="money-empty-actions flex flex-wrap gap-2">
                      <button type="button" className="btn-ghost" onClick={() => setMonth(latestMonth)}>
                        {t("Expenses.openLatestMonth", { month: moneyMonth(latestMonth, "heading") })}
                      </button>
                    </div>
                  )}
                  {emptyActions.canUseTemplates && (
                    <div className="money-empty-templates flex flex-wrap gap-2" role="group" aria-label={t("Expenses.quickTemplates")}>
                      {quickTemplates.map(item => (
                        <button key={item.id} type="button" className="money-empty-chip inline-flex items-center gap-1.5 max-w-full min-h-tap wrap-anywhere"
                          onClick={() => item.template ? openExpenseTemplate(item.template) : openExpenseCategory(item.category)}>
                          <Glyph name={moneyCategories[item.category].glyph} className="sm" />
                          <span>{item.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {(emptyActions.canUseReceipt || emptyActions.canImportBank || emptyActions.canImportCsv || emptyActions.canUploadWorkOrder) && (
                    <div className="money-empty-actions flex flex-wrap gap-2">
                      {emptyActions.canUseReceipt && openReceipt && (
                        <button type="button" className="btn-ghost" onClick={openReceipt}>{t("Expenses.receiptPhoto")}</button>
                      )}
                      {emptyActions.canImportBank && openBank && (
                        <button type="button" className="btn-ghost" onClick={openBank}>{t("Expenses.bankStatement")}</button>
                      )}
                      {emptyActions.canImportCsv && openCsvImport && (
                        <button type="button" className="btn-ghost" onClick={openCsvImport}>{t("Expenses.importSpreadsheet")}</button>
                      )}
                      {emptyActions.canUploadWorkOrder && openLastOrder && (
                        <button type="button" className="btn-ghost" onClick={openLastOrder}>{t("Expenses.workOrder")}</button>
                      )}
                    </div>
                  )}
                  {!isOnline && <p className="money-empty-offline text-caption text-secondary" role="status">{t("Expenses.offlineActionsHint")}</p>}
                </>
              )}
            </div>}
        </div>
        <div className="expense-links">
          <button className="auto-row mobile-journal-link" type="button" data-route="journal" onClick={() => openJournal()}><Glyph name="receipt" /><span>{t("Expenses.operationsJournal")}</span><Glyph name="chevron-right" className="sm" /></button>
          <button className="auto-row mobile-mileage-status" type="button" onClick={onOpenOdometer}>
            <Glyph name="gauge" />
            <span>{t("Home.mileage")}<small>{staleMileage ? t("Home.mileageIsOutOfDate") : hasMileage ? t("Expenses.mileageUpToDate") : t("HomeReserve.mileageNotSet")}</small></span>
            <Glyph name="chevron-right" className="sm" />
          </button>
        </div>
      </div>
      {history.data && odometer.data && (
        <AccountingGapBanner
          carId={carId}
          expenses={history.data.items}
          readings={odometer.data.items}
          historyTruncated={history.data.items.length >= 100}
          onOpenBank={openBank}
          onAddExpense={onAddExpense}
        />
      )}
      <HomeReserve
        templateQuery={reserveTemplates}
        serverForecast={summary?.forecast}
        summaryPending={query.isPending || query.isPlaceholderData}
        onRetrySummary={() => void query.refetch()}
        today={today}
        hasMileage={hasMileage}
        staleMileage={staleMileage}
      />
      {!!summary?.entryCount && <section className="auto-section mobile-expenses-categories">
        <div className="auto-section-title"><h2>{t("Expenses.byCategory")}</h2></div>
        {positives.length > 1 && <div className="stackbar" aria-hidden="true">
          {positives.map((bucket, index) => <i key={bucket.category} data-grow="" style={{ animationDelay: index * 35 + "ms", width: `${bucket.totalKopecks / positiveTotal * 100}%`, background: moneyCategories[bucket.category].color }} />)}
        </div>}
        <div className="mobile-category-list" key={carId + ":" + month}>{categories.map(bucket => {
          const category = moneyCategories[bucket.category];
          return <button type="button" key={bucket.category} data-route="journal" data-category={category.key} onClick={() => openJournal(bucket.category)}>
            <Glyph name={category.glyph} />
            <span>{category.label}</span>
            <b>{money(bucket.totalKopecks)}</b>
            <span>{summary.totalKopecks > 0 && bucket.totalKopecks >= 0 ? `${bucket.sharePercent}%` : "—"}</span>
            <Glyph name="chevron-right" className="sm" />
          </button>;
        })}</div>
        {(distanceCost != null || liters > 0) && <dl className="mobile-metrics flex flex-wrap gap-x-4 gap-y-2.5 mt-3 mb-0 mx-0 *:flex-auto">
          <div><dt>{perDistance}</dt><dd>{distanceCost != null ? money(distanceCost, true) : "—"}</dd></div>
          <div><dt>{t("Expenses.fuelAdded")}</dt><dd>{liters > 0 ? formatLiters(liters) : "—"}</dd></div>
          <div><dt>{perVolume}</dt><dd>{volumeCost != null ? money(volumeCost, true) : "—"}</dd></div>
        </dl>}
      </section>}
      {(hasHistory || analytics.isError || analytics.isPaused) && <section className="auto-section m-chart">
        <div className="auto-section-title"><h2>{t("Expenses.trends")}</h2>
          <button type="button" className="min-h-tap" data-report="annual" aria-haspopup="dialog" onClick={() => setReport(true)}>{t("Expenses.annualReport")} <Glyph name="chevron-right" className="sm" /></button>
        </div>
        {hasChart && months ? <ExpenseTimeline key={month} points={months} month={month} currency={currency}
          onOpenMonth={openJournalMonth} />
          : analytics.isError || analytics.isPaused ? <MoneyLoadError error={analytics.error} retrying={analytics.isFetching} retry={() => void analytics.refetch()} />
          : months ? <p className="mobile-empty">{t("Expenses.noExpensesInTheLastSevenMonths")}</p>
          : <p className="mobile-empty" role="status">{loading}</p>}
      </section>}
      <ReportSection>
        <MonthlyReportPanel month={month} onSelectMonth={setMonth} isOffline={!isOnline} compact
          onOpenExpense={onOpenExpense} onOpenMaintenanceItem={onOpenMaintenanceItem} />
      </ReportSection>
      <button type="button" className="auto-row money-tools" aria-haspopup="dialog" onClick={() => setTools("analytics")}><Glyph name="chart" /><span>{t("Expenses.analyticsAndStatements")}</span><Glyph name="chevron-right" className="sm" /></button>
    </div>
    {tools === "analytics" && <AnalyticsTools month={month} onClose={() => setTools(null)} onOpenOwnershipCost={() => setTools("ownership")} />}
    {tools === "ownership" && <OwnershipCostSheet month={month} onClose={() => setTools(null)} />}
    {report && <AnnualSheet month={month} onClose={() => setReport(false)} />}
  </>;
});
