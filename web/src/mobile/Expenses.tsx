import "../styles/records.css";
import "../styles/secondary.css";
import { prefersReducedMotion } from "../lib/motion.ts";
import { AnimatedMoney } from "../ui/Number.tsx";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useState, useRef, useLayoutEffect, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import type { Expense, ExpenseTemplate, MaintenanceItem, MonthlyExpensePoint } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { annualDistanceLabel } from "../lib/annual-report.ts";
import { displayCarName } from "../lib/car-name.ts";
import { locale, t } from "../lib/i18n.ts";
import { resolveOnboardingRole, type OnboardingRole } from "../lib/onboarding.ts";
import { selectionHaptic } from "../lib/telegram.ts";
import { currentMonthIso, formatDateRangeRu, formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { useCarPassportQuery, useExpenseHistoryQuery, useMarketQuery, useMonthComparison, useMonthlyAnalyticsQuery, useOdometerQuery, useSummaryQuery, useTemplatesQuery } from "../lib/queries.ts";
import { distanceFactor, regional, volumeFactor } from "../lib/regional.ts";
import { AccountingGapBanner } from "../components/AccountingGapBanner.tsx";
import { HomeReserve } from "./HomeReserve.tsx";
import { hasFreshMileage } from "./ServiceData.ts";
import { BackButton, Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { useHorizontalSwipe } from "../lib/useHorizontalSwipe.ts";
import { PendingDraftsQueue } from "./PendingDraftsQueue.tsx";
import { type MobileWorkspace, useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import {
  buildEmptyExpenseTemplates,
  latestOtherMonth,
  resolveExpensesEmptyActions,
  resolveExpensesEmptyState,
} from "./empty-states.ts";
import { isMoneyRefund, moneyCategories, moneyMonth } from "./MoneyData.ts";
import "./Money.css";
import { ExpenseSummary } from "./ExpenseSummary.tsx";
import { ExpenseDownloads, RecapButton } from "./ExpenseReports.tsx";

const MonthlyReportPanel = lazy(() => import("../components/MonthlyReportPanel.tsx").then(m => ({ default: m.MonthlyReportPanel })));
const AnnualReport = lazy(() => import("../components/AnnualReport.tsx").then(m => ({ default: m.AnnualReport })));

const ExpenseTrend = lazy(() => import("../components/ExpenseTrend.tsx").then(m => ({ default: m.ExpenseTrend })));
const MarketPrices = lazy(() => import("../components/MarketPrices.tsx").then(m => ({ default: m.MarketPrices })));
const ExpenseComparison = lazy(() => import("../components/ExpenseComparison.tsx").then(m => ({ default: m.ExpenseComparison })));
const OwnershipCostView = lazy(() => import("../components/OwnershipCostView.tsx").then(m => ({ default: m.OwnershipCostView })));
const FuelTrend = lazy(() => import("../components/FuelTrend.tsx").then(m => ({ default: m.FuelTrend })));
const RecurringDueBanner = lazy(() => import("../components/RecurringDueBanner.tsx").then(m => ({ default: m.RecurringDueBanner })));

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
  const { car, isOnline } = useWorkspaceSession();
  const { sheets } = useWorkspaceFeatures();
  const { canWriteNonFuel } = useGarageAccess();
  const { currency } = useCarScope();
  const query = useSummaryQuery(month, true, "year");
  const report = query.data;
  const km = report?.distanceKm;
  const unitCost = report?.distanceCoverage?.complete && km != null && km > 0 ? report.totalKopecks * distanceFactor / km : null;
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
        {hasDistance && <div className={annualRow}><dt className="text-secondary">{annualDistanceLabel(report)}</dt><dd className={annualValue}>{formatOdometerKm(km)}</dd></div>}
        {cost != null && <div className={annualRow}><dt className="text-secondary">{perDistance}</dt><dd className={annualValue}>{formatKopecks(cost, { currency, alwaysShowKopecks: true })}</dd></div>}
      </dl>
      {hasDistance && cost != null ? <details className="annual-cost-details">
        <summary>{t("Expenses.howTheCostIsCalculated")}</summary>
        <p className="tnum">{formatKopecks(report.totalKopecks, { currency })} ÷ {formatOdometerKm(km)} {exactDistance && cost === unitCost ? "=" : "≈"} {formatKopecks(cost, { currency, alwaysShowKopecks: true })}</p>
      </details> : <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="m-0">{hasDistance ? t("Expenses.partialDistance") : t("Expenses.recordMileageToCalculateCostPerDistance")}</p>
        {canWriteNonFuel && <button type="button" className="btn-ghost min-h-tap" onClick={() => { onClose(); sheets.handleOpenCarSheet("odometer"); }}>{t("Home.setMileage")}</button>}
      </div>}
      <Suspense fallback={<p role="status">{loading}</p>}>
        <AnnualReport summary={report} currency={currency} />
        <RecapButton summary={report} closeAnnual={onClose} />
      </Suspense>
    </div> : query.isError || query.isPaused ? <MoneyLoadError message={t("Expenses.annualLoadFailed")} offline={query.isPaused || !isOnline} retrying={query.isFetching} retry={() => void query.refetch()} /> : <p className="mobile-empty" role="status">{loading}</p>}
  </MobileSheet>;
}

function MoneyLoadError({ message, offline, retrying, retry }: { message: string; offline?: boolean; retrying?: boolean; retry: () => void }) {
  return <div className="mobile-empty">
    <p role={offline ? "status" : "alert"}>{message}{offline && " " + t("Expenses.noInternetConnection")}</p>
    <button type="button" className="mobile-text-button" disabled={offline || retrying} aria-busy={retrying || undefined} onClick={retry}>{t("Expenses.retry")}</button>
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
  const plot = useRef<HTMLDivElement>(null);
  const previewedMonth = useRef<string | null>(null);
  const active = points.find(point => point.month === (preview ?? selected)) ?? points.at(-1);

  useLayoutEffect(() => {
    const container = plot.current;
    if (!container) return;
    function revealMonth() {
      if (!container) return;
      const button = container.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!button) return;
      // Keep both edge labels whole even when seven touch targets need horizontal scrolling.
      const minWidth = Number.parseFloat(getComputedStyle(button).minWidth);
      const visible = Math.max(1, Math.floor(container.clientWidth / minWidth));
      container.style.setProperty("--month-width", visible < points.length ? `${100 / visible}%` : "0px");
      const bounds = container.getBoundingClientRect();
      const bar = button.getBoundingClientRect();
      container.scrollLeft += Math.min(0, bar.left - bounds.left) + Math.max(0, bar.right - bounds.right);
    }
    revealMonth();
    const observer = new ResizeObserver(revealMonth);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected, points]);

  function periodAt(event: PointerEvent<HTMLDivElement>) {
    const container = event.currentTarget;
    const x = event.clientX - container.getBoundingClientRect().left + container.scrollLeft;
    const index = Math.floor(x / container.scrollWidth * points.length);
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
    <div className="chart-wrap" role="group" aria-label={t("Expenses.expensesOverSevenMonths")}>
      <div className="chart-y" aria-hidden="true"><span>{axisLabel.format(max)}</span><span>{axisLabel.format((max + min) / 2)}</span><span>{axisLabel.format(min)}</span></div>
      <div ref={plot} className="chart-plot" data-refund-range={floor < 0 || undefined}
        style={{ "--money-baseline": `${max / range * 100}%` } as CSSProperties}
        onPointerDown={event => {
          if (!event.isPrimary) { cancelPreview(); return; }
          if (event.pointerType === "touch" && event.currentTarget.scrollWidth > event.currentTarget.clientWidth) return;
          if (event.button !== 0 || event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
          pointer.current = event.pointerId;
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
          aria-pressed={period === selected} aria-label={`${moneyMonth(period, "short")} ${period.slice(0, 4)}: ${money(totalKopecks)}`}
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
    {active && <div className="chart-readout mt-2" data-current={active.month === month || undefined}>
      <span className="sr-only" aria-live="polite" aria-atomic="true">{moneyMonth(active.month, "heading")}: {money(active.totalKopecks)}</span>
      <button type="button" data-route-opener="chart-month" className="chart-open-month grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 min-h-tap max-w-full"
        aria-description={t("Expenses.openMonth")}
        onClick={() => onOpenMonth(active.month)}>
        <span><span>{t("Expenses.openTransactions", { month: moneyMonth(active.month) })}</span> <strong>{money(active.totalKopecks)}</strong></span>
        <Glyph name="chevron-right" className="sm" />
      </button>
      <div className="chart-foot"><span>{t("Expenses.averageOver7Months")}</span><b>{money(Math.round(total / points.length))}</b></div>
    </div>}
  </>;
});

function FuelStatsSheet({ month, onClose, history }: { month: string; onClose: () => void; history: ReturnType<typeof useExpenseHistoryQuery> }) {
  const { isOnline } = useWorkspaceSession();
  const { expenses } = useWorkspaceFeatures();
  return <MobileSheet title={t("Expenses.fuelStats")} onClose={onClose}>
    <div className="expenses-dashboard">
      <Suspense fallback={<p role="status">{t("FuelTrend.loadingFuelTrends")}</p>}>
        <FuelTrend month={month} isOffline={!isOnline} expenses={history.data?.items} onComplete={expenses.handleOpenEditExpense} />
        {history.isError || history.isPaused || (!history.data && !isOnline)
          ? <MoneyLoadError message={t("Expenses.fuelBreakdownFailed")} offline={!isOnline || history.isPaused}
              retrying={history.isFetching} retry={() => void history.refetch()} />
          : !history.data && <p role="status">{t("Expenses.fuelBreakdownLoading")}</p>}
      </Suspense>
    </div>
  </MobileSheet>;
}

function OwnershipDetails({ month, onClose }: { month: string; onClose: () => void }) {
  const { car, user, isOnline } = useWorkspaceSession();
  const { forms } = useWorkspaceFeatures();
  const summary = useSummaryQuery(month);
  const market = useMarketQuery();
  const passport = useCarPassportQuery(isOnline);
  const report = summary.data?.month === month ? summary.data : undefined;
  return <>
    {!report && (summary.isError || summary.isPaused) ? <MoneyLoadError message={t("Expenses.summaryLoadFailed")} offline={!isOnline || summary.isPaused} retrying={summary.isFetching} retry={() => void summary.refetch()} />
      : !report ? <p role="status">{loading}</p>
      : <Suspense fallback={<p role="status">{loading}</p>}>
        <div className="expenses-dashboard">
          <OwnershipCostView cost={report.ownershipCost} watch={market.data?.watch} marketCar={car} serverForecast={report.forecast}
            onRetryMarket={market.isError && !market.isFetching ? () => void market.refetch() : undefined}
            onOpenMaintenanceItem={item => { onClose(); forms.openMaintenanceItem(item); }}
            carId={car.id} carSpec={car.spec} engineSpec={passport.data?.engine}
            cityCode={user.cityCode || user.suggestedCityCode} fuelStats={car.fuelStats} isOffline={!isOnline} />
        </div>
      </Suspense>}
  </>;
}

function AllTimeExpenses({ month }: { month: string }) {
  const { isOnline } = useWorkspaceSession();
  const { currency } = useCarScope();
  const query = useSummaryQuery(month, true, "all");
  const summary = query.isPlaceholderData ? undefined : query.data;
  if (!summary) {
    return query.isError || query.isPaused
      ? <MoneyLoadError message={t("Expenses.summaryLoadFailed")} offline={!isOnline || query.isPaused}
          retrying={query.isFetching} retry={() => void query.refetch()} />
      : <p role="status">{loading}</p>;
  }
  const cost = summary.costPerKmKopecks;
  return <div className="auto-section">
    <dl>
      <div className={annualRow}><dt>{t("ExpensesTab.allTimeTotal")}</dt><dd className={annualValue}>{formatKopecks(summary.totalKopecks, { currency })}</dd></div>
      {cost != null && <div className={annualRow}><dt>{perDistance}</dt><dd className={annualValue}>
        {formatKopecks(Math.round(cost * distanceFactor), { currency, alwaysShowKopecks: true })}
      </dd></div>}
      {summary.byCategory.map(item => <div key={item.category} className={annualRow}>
        <dt>{moneyCategories[item.category].label}</dt><dd className={annualValue}>{formatKopecks(item.totalKopecks, { currency })}</dd>
      </div>)}
    </dl>
  </div>;
}

function VehicleMarket() {
  const { car, isOnline } = useWorkspaceSession();
  const market = useMarketQuery();
  return <MarketPrices car={car} isOffline={!isOnline} query={market} />;
}

function AnalyticsTools({ onClose, month, onOpenMonth }: { onClose: () => void; month: string; onOpenMonth: (month: string) => void }) {
  const { isOnline } = useWorkspaceSession();
  const { openBank, openCsvImport } = useWorkspaceNavigationContext();
  const { forms, sheets } = useWorkspaceFeatures();
  const { canWriteNonFuel } = useGarageAccess();
  const { currency } = useCarScope();
  const [detail, setDetail] = useState<"ownership" | "compare" | "trend" | "all" | "market" | null>(null);
  const titles = {
    ownership: t("ExpensesTab.ownershipCost"), compare: t("ExpenseComparison.comparePeriods"),
    trend: t("ExpenseTrend.spendingTrends"), all: t("ExpensesTab.allTimeTotal"), market: t("MarketPrices.listingPrices"),
  };
  const previous = useRef(detail);
  const backButton = useRef<HTMLButtonElement>(null);
  const reportActions = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const returning = previous.current;
    const target = detail ? backButton.current : returning && reportActions.current?.querySelector<HTMLButtonElement>(`[data-analytics-detail="${returning}"]`);
    previous.current = detail;
    target?.focus();
  }, [detail]);
  const back = () => setDetail(null);
  const title = detail ? titles[detail] : t("Expenses.analyticsAndStatements");
  const forecast = useSummaryQuery(currentMonthIso()).data?.forecast;
  const forecastPeriod = forecast
    ? `${formatDateRu(forecast.asOf)} — ${formatDateRu(forecast.until, Number(forecast.asOf.slice(0, 4)))}`
    : `3 ${t("Forecast.mo")}`;
  const files = [
    { title: t("Expenses.bankStatementReconciliation"), icon: "receipt", run: openBank, hint: t("Expenses.compareTheBankStatementWithYourJournalTo") },
    { title: t("Expenses.importSpreadsheet"), icon: "upload", run: openCsvImport, hint: t("Expenses.addSpreadsheetEntriesToTheJournal") },
  ];
  return <MobileSheet title={title} sub={detail === "ownership" || detail === "compare" ? moneyMonth(month, "heading") : undefined}
    onClose={onClose} onBack={detail ? back : onClose}
    headerAction={detail && <BackButton ref={backButton} className="order-first" onClick={back} />}>
    {detail === "ownership" ? <OwnershipDetails month={month} onClose={onClose} />
      : detail === "compare" ? <Suspense fallback={<p role="status">{loading}</p>}>
        <div className="expenses-dashboard"><ExpenseComparison month={month} isOffline={!isOnline} inSheet /></div>
      </Suspense>
      : detail === "trend" ? <Suspense fallback={<p role="status">{loading}</p>}>
        <div className="expenses-dashboard"><ExpenseTrend month={month} isOffline={!isOnline} onOpenMonth={next => { onClose(); onOpenMonth(next); }} /></div>
      </Suspense>
      : detail === "all" ? <AllTimeExpenses month={month} />
      : detail === "market" ? <Suspense fallback={<p role="status">{loading}</p>}><VehicleMarket /></Suspense>
      : <div ref={reportActions} className="car-actions money-analysis">
      <h3>{t("Expenses.reports")}</h3>
      {([
        ["compare", "layers"], ["ownership", "chart"], ["trend", "chart"], ["all", "receipt"],
        ...(currency === "RUB" ? [["market", "car"]] as const : []),
      ] as const).map(([id, icon]) => <button key={id} className="auto-row"
        type="button" data-analytics-detail={id} onClick={() => setDetail(id)}>
        <Glyph name={icon} /><span>{titles[id]}{(id === "ownership" || id === "compare") && <small>{moneyMonth(month, "heading")}</small>}</span>
        <Glyph name="chevron-right" className="sm" />
      </button>)}
      <button className="auto-row" type="button" onClick={() => { onClose(); forms.openMaintenanceSheet({ kind: "ownership", section: "forecast", forecast }); }}>
        <Glyph name="calendar" /><span>{t("Service.serviceForecast")}<small>{forecastPeriod}</small></span><Glyph name="chevron-right" className="sm" />
      </button>
      {canWriteNonFuel && <h3>{t("Expenses.addRecords")}</h3>}
      {canWriteNonFuel && isOnline && currency === "RUB" && <button className="auto-row" type="button"
        onClick={() => { onClose(); sheets.handleOpenVoice("manual"); }}>
        <Glyph name="mic" /><span>{t("Expenses.bulkVoice")}</span><Glyph name="chevron-right" className="sm" />
      </button>}
      {files.map(({ title, icon, run, hint }) => run && <button className="auto-row" type="button" key={title} onClick={() => { onClose(); run(); }}>
        <Glyph name={icon} /><span>{title}<small>{hint}</small></span><Glyph name="chevron-right" className="sm" />
      </button>)}
      {canWriteNonFuel && !isOnline && currency === "RUB" && <p className="text-caption text-secondary">{t("Expenses.bankNeedsConnection")}</p>}
    </div>}
  </MobileSheet>;
}

export default function Expenses() {
  const { selectedCar, car, readOnly, canAddExpense, manageCar, isArchived, isOnline, platform } = useWorkspaceSession();
  const { journal, forms, expenses } = useWorkspaceFeatures();
  const {
    openImportedJournal: openJournalMonth, openJournal, openExpense, openExpenseCategory, openExpenseTemplate,
    openReceipt, openBank, openCsvImport, openLastOrder,
  } = useWorkspaceNavigationContext();
  const role = resolveOnboardingRole({
    manageCar,
    editor: selectedCar.accessRole === "editor",
    readOnly,
    archived: isArchived,
  });
  const hasMileage = car.odometerKm > 0 || car.odometerUpdatedAt != null;
  const staleMileage = !hasFreshMileage(car.odometerUpdatedAt);
  const addExpense = useCallback(() => openExpense(), [openExpense]);
  const records = journal.expensesQuery.isPlaceholderData ? undefined : journal.expensesQuery.data;
  return <ExpenseOverview carId={selectedCar.id} month={journal.month} overviewMonth={journal.overviewMonth}
    itemsStatus={platform === "mobile" && !records && (journal.expensesQuery.isError || journal.expensesQuery.isPaused
      ? <MoneyLoadError message={t("Expenses.operationsLoadFailed")} offline={!isOnline || journal.expensesQuery.isPaused} retrying={journal.expensesQuery.isFetching} retry={() => void journal.expensesQuery.refetch()} />
      : <p role="status">{t("OverviewTab.loadingTransactions")}</p>)}
    items={records?.items}
    templates={journal.templatesQuery.data?.items}
    setMonth={journal.setMonth} openJournalMonth={openJournalMonth} role={role} isArchived={isArchived} isOnline={isOnline} compact={platform === "mobile"}
    hasMileage={hasMileage} staleMileage={staleMileage}
    onOpenExpense={expenses.handleOpenEditExpense} onOpenMaintenanceItem={forms.openMaintenanceItem}
    onAddExpense={canAddExpense && !isArchived ? addExpense : undefined}
    openJournal={openJournal}
    openExpenseCategory={openExpenseCategory} openExpenseTemplate={openExpenseTemplate}
    openReceipt={openReceipt} openBank={openBank} openCsvImport={openCsvImport} openLastOrder={openLastOrder} />;
}

type OverviewProps = Pick<MobileWorkspace,
  "openJournal" | "openExpenseCategory" | "openExpenseTemplate" | "openReceipt" | "openBank" | "openCsvImport" | "openLastOrder"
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
  onOpenExpense: (expense: Expense, opener: HTMLElement) => void;
  onOpenMaintenanceItem: (item: MaintenanceItem) => void;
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
  return <section ref={section} className="mobile-monthly-report">
    <Suspense fallback={pending}>{ready ? children : pending}</Suspense>
  </section>;
}

// Keep the report mounted without redrawing it when a sheet opens over it.
const ExpenseOverview = memo(function ExpenseOverview({
  carId, month, overviewMonth, itemsStatus, items, templates, setMonth, openJournalMonth, role, isArchived, isOnline, compact,
  hasMileage, staleMileage, onOpenExpense, onOpenMaintenanceItem, onAddExpense,
  openJournal, openExpenseCategory, openExpenseTemplate, openReceipt, openBank, openCsvImport, openLastOrder,
}: OverviewProps) {
  const { currency } = useCarScope();
  const [tools, setTools] = useState<"analytics" | "fuel" | null>(null);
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
  const analytics = useMonthlyAnalyticsQuery(month);
  const months = useMemo(() => analytics.data?.months.slice(-7), [analytics.data?.months]);
  const total = summary?.overviewTotalKopecks ?? summary?.totalKopecks ?? 0;
  const matched = useMonthComparison(month, today, query.isError ? undefined : summary, total);
  const comparison = matched?.deltaPercent;
  const year = Number(today.slice(0, 4));
  const comparisonLabel = matched && today.startsWith(month) ? t("Expenses.partialMonthComparison", {
    current: formatDateRangeRu(matched.current.from, matched.current.to, year),
    previous: formatDateRangeRu(matched.previous.from, matched.previous.to, year),
  }) : t("Expenses.fromLastMonth");
  const money = (amount: number, fraction = false) => formatKopecks(amount, { currency, alwaysShowKopecks: fraction });
  const [panel, setPanel] = useState<"reserve" | "report" | null>(null);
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
  const distanceCost = summary?.distanceCoverage?.complete && km != null && km > 0 ? Math.round(total * distanceFactor / km) : null;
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

  // The selected month moves between the loading header and the keyed summary.
  const pickerRef = useRef<HTMLSelectElement>(null);
  const focusMonth = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusMonth.current !== month) return;
    if (document.activeElement === document.body) pickerRef.current?.focus({ preventScroll: true });
    if (emptyState !== "loading" || document.activeElement !== pickerRef.current) focusMonth.current = null;
  }, [month, emptyState]);
  const picker = periods.length > 1 && <select ref={pickerRef} className="expense-month" data-swipeable="" aria-label={t("ExpensesTab.month")} value={month}
    onChange={event => {
      focusMonth.current = event.currentTarget.value;
      setMonth(event.currentTarget.value);
    }}>
    {periods.map(period => <option key={period} value={period}>{moneyMonth(period, compact ? "heading" : undefined)}</option>)}
  </select>;
  const reserve = <HomeReserve
    compact={compact}
    expanded={panel === "reserve"}
    onToggle={() => setPanel(panel === "reserve" ? null : "reserve")}
    templateQuery={reserveTemplates}
    serverForecast={summary?.forecast}
    summaryPending={query.isPending || query.isPlaceholderData}
    onRetrySummary={() => void query.refetch()}
    today={today}
    hasMileage={hasMileage}
    staleMileage={staleMileage}
  />;
  const reports = <section className="expense-report auto-section" aria-label={t("Expenses.reports")}>
    <div className="flex items-center gap-x-4 flex-wrap">
      <button type="button" className="link inline-flex items-center gap-1 min-h-tap" data-report="annual" aria-haspopup="dialog" onClick={() => setReport(true)}>
        {t("Expenses.annualReport")} <Glyph name="chevron-right" className="sm" />
      </button>
      {summary && <RecapButton summary={summary} />}
    </div>
    <ReportSection>
      <MonthlyReportPanel key={carId} isOffline={!isOnline} compact
        onOpenExpense={onOpenExpense} onOpenMaintenanceItem={onOpenMaintenanceItem} />
    </ReportSection>
    <ExpenseDownloads />
    <button type="button" className="auto-row money-tools" aria-haspopup="dialog" onClick={() => setTools("analytics")}><Glyph name="chart" /><span>{t("Expenses.analyticsAndStatements")}</span><Glyph name="chevron-right" className="sm" /></button>
  </section>;
  const metrics = !!summary?.entryCount && (distanceCost != null || liters > 0 || categories.some(bucket => bucket.category === "fuel")) &&
    <div className="mobile-metrics money-metrics flex flex-wrap items-start gap-x-3 gap-y-2 mt-3 *:flex-auto">
      <dl className="m-0"><dt>{perDistance}</dt><dd>{distanceCost != null ? money(distanceCost, true) : "—"}</dd></dl>
      <button type="button" className="money-fuel-stats min-h-tap text-start" aria-haspopup="dialog" onClick={() => setTools("fuel")}>
        <span className="sr-only">{t("Expenses.fuelStats")}</span>
        <span><span>{t("Expenses.fuelAdded")}</span><b>{liters > 0 ? formatLiters(liters) : "—"}</b></span>
        <span><span>{perVolume}</span><b>{volumeCost != null ? money(volumeCost, true) : "—"}</b></span>
        <Glyph name="chevron-right" className="sm" />
      </button>
    </div>;
  const timeline = (hasHistory || analytics.isError || analytics.isPaused) && <section className="auto-section m-chart" data-swipe="">
    <div className="auto-section-title"><h2>{t("Expenses.trends")}</h2></div>
    {hasChart && months ? <ExpenseTimeline key={month} points={months} month={month} currency={currency}
      onOpenMonth={openJournalMonth} />
      : analytics.isError || analytics.isPaused ? <MoneyLoadError message={t("Expenses.trendLoadFailed")} offline={!isOnline || analytics.isPaused} retrying={analytics.isFetching} retry={() => void analytics.refetch()} />
      : months ? <p className="mobile-empty">{t("Expenses.noExpensesInTheLastSevenMonths")}</p>
      : <p className="mobile-empty" role="status">{loading}</p>}
    </section>;
  const showSummary = compact && emptyState === null && summary;
  const reading = <div className="mobile-month-total">
    <button type="button" className="mobile-journal-link" data-route="journal" data-route-opener="month-total" aria-label={money(total) + " · " + t("Expenses.operationsJournal")}
      onClick={event => { event.currentTarget.focus({ preventScroll: true }); openJournalMonth(month); }}>
      <strong><AnimatedMoney kopecks={total} currency={currency} /></strong>
      <span className="inline-flex items-center gap-1 text-caption text-secondary">{t("Expenses.journal")}<Glyph name="chevron-right" className="sm" /></span>
    </button>
    {comparison != null && <p>{comparison === 0 ? t("Expenses.noChange") : `${comparison < 0 ? "↓" : "↑"} ${percent.format(Math.abs(comparison))}%`} <span>{comparisonLabel}</span></p>}
  </div>;
  return <>
    {compact ? <h1 className="sr-only">{t("Expenses.expenses")}</h1>
      : <MobileHead title={t("Expenses.expenses")} sub={moneyMonth(month, "heading")} />}
    <div className="money-overview">
      {compact && <div className="expense-shortcuts">
        {reserve}
        <button type="button" className="expense-shortcut" data-show-report="" aria-expanded={panel === "report"}
          onClick={() => setPanel(panel === "report" ? null : "report")}>
          <Glyph name="doc" /><strong>{t("Expenses.makeReport")}</strong><span>{t("Expenses.reportPeriods")}</span>
        </button>
        {panel === "report" && reports}
      </div>}
      <PendingDraftsQueue />
      <Suspense fallback={null}>
        <RecurringDueBanner enabled={isOnline && !isArchived} />
      </Suspense>
      <div className="money-overview-summary" {...monthSwipe}>
        {compact && !showSummary && <span className="spend-month">
          <span aria-hidden={!!picker}>{moneyMonth(month, "heading")}</span>{picker}{picker && <Glyph name="chevron-down" className="sm" />}
        </span>}
        {!compact && picker}
        <div className="money-overview-total">
          {emptyState === "offline" || emptyState === "error" ? <MoneyLoadError message={t("Expenses.summaryLoadFailed")} offline={emptyState === "offline"} retrying={query.isFetching} retry={() => void query.refetch()} />
            : emptyState === "loading" ? <p className="mobile-empty" role="status">{loading}</p>
            : showSummary ? <ExpenseSummary key={carId + ":" + month} month={month} today={today} currency={currency}
                categories={categories} items={items} itemsStatus={itemsStatus} total={reading} picker={picker} metrics={metrics} timeline={timeline} />
            : emptyState === null && summary ? reading : <div className="mobile-empty money-empty-card grid gap-2 justify-items-start text-start" data-empty-state={emptyState ?? undefined}>
              <strong>{t("Expenses.noExpensesThisMonthYet")}</strong>
              {emptyState === "readonly"
                ? <p role="status">{isArchived ? t("Expenses.archivedEmptyHint") : onAddExpense ? t("Home.fuelOnlyEmptyHint") : t("Expenses.readOnlyEmptyHint")}</p>
                : <p>{emptyState === "empty_month" ? t("Expenses.emptyMonthHint") : t("Expenses.firstRunHint")}</p>}
              <div className="money-empty-actions flex flex-wrap gap-2">
                {latestMonth && <button type="button" className="btn-ghost" onClick={() => setMonth(latestMonth)}>
                  {t("Expenses.openLatestMonth", { month: moneyMonth(latestMonth, "heading") })}
                </button>}
                <button type="button" className="link min-h-tap mobile-journal-link" data-route="journal" data-route-opener="journal" onClick={() => openJournal()}>
                  {t("Expenses.operationsJournal")} <Glyph name="chevron-right" className="sm" />
                </button>
              </div>
              {emptyState !== "readonly" && (
                <>
                  {emptyActions.canUseTemplates && (
                    <div className="money-empty-templates flex flex-wrap gap-2" role="group" aria-label={t("Expenses.quickTemplates")}>
                      {quickTemplates.map(item => (
                        <button key={item.id} type="button" data-category={item.category} className="money-empty-chip inline-flex items-center gap-1.5 max-w-full min-h-tap wrap-anywhere"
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
        {!compact && metrics}
      </div>
      {!compact && <div className="money-planning">
        <div className="grid min-w-0 gap-4">{reserve}{timeline}</div>
        {reports}
      </div>}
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
      {compact && !showSummary && timeline}
      {!compact && !!summary?.entryCount && <section className="auto-section mobile-expenses-categories">
        <div className="auto-section-title"><h2>{t("Expenses.byCategory")}</h2></div>
        {positives.length > 1 && <div className="stackbar" aria-hidden="true">
          {positives.map((bucket, index) => <i key={bucket.category} data-grow="" style={{ animationDelay: index * 35 + "ms", width: `${bucket.totalKopecks / positiveTotal * 100}%`, background: moneyCategories[bucket.category].color }} />)}
        </div>}
        <div className="mobile-category-list" key={carId + ":" + month}>{categories.map(bucket => {
          const category = moneyCategories[bucket.category];
          return <button type="button" key={bucket.category} data-route="journal" data-category={bucket.category} data-route-opener={`category-${category.key}`} onClick={() => openJournal(bucket.category)}>
            <Glyph name={category.glyph} />
            <span>{category.label}</span>
            <b>{money(bucket.totalKopecks)}</b>
            <span>{summary.totalKopecks > 0 && bucket.totalKopecks >= 0 ? `${bucket.sharePercent}%` : "—"}</span>
            <Glyph name="chevron-right" className="sm" />
          </button>;
        })}</div>
      </section>}
    </div>
    {tools === "analytics" && <AnalyticsTools month={month} onOpenMonth={setMonth} onClose={() => setTools(null)} />}
    {tools === "fuel" && <FuelStatsSheet month={month} history={history} onClose={() => setTools(null)} />}
    {report && <AnnualSheet month={month} onClose={() => setReport(false)} />}
  </>;
});
