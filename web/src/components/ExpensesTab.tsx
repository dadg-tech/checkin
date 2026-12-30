import { distanceFactor, regional } from "../lib/regional.ts";
import { t } from "../lib/i18n.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { EmptyExpenseActions, type EmptyExpenseActionsProps } from "./EmptyExpenseActions.tsx";
import { useOptionalWorkspaceSession } from "../lib/workspace-session.ts";
import { useEffect, useState } from "react";
import { useCarScope } from "../lib/car-scope.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import type { CarResponse, Expense, ExpenseCategory, ExpenseSummaryPeriod, FuelCompletion, MaintenanceItem, MonthlySummaryResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, formatExpenseDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { downloadExpensesExport } from "../lib/expense-export-download.ts";
import type { ExpenseExportFormat } from "../lib/expenses-export.ts";
import { formatConsumption, formatLiters, formatOdometerKm, formatSignedPercent, formatWrappableKopecks } from "../lib/money.ts";
import type { OnboardingRole } from "../lib/onboarding.ts";
import {
  useCarPassportQuery,
  useCompareAnalyticsQuery,
  useExpenseHistoryQuery,
  useFuelHistoryQuery,
  useMarketQuery,
  useOdometerQuery,
  useSessionQuery,
  useSummaryQuery,
} from "../lib/queries.ts";
import { computePresetRanges } from "../lib/date-ranges.ts";
import { AnnualReport } from "./AnnualReport.tsx";
import { buildWrapped, type WrappedCard } from "../lib/wrapped.ts";
import { AccountingGapBanner } from "./AccountingGapBanner.tsx";
import { ExpenseComparison } from "./ExpenseComparison.tsx";
import { ExpenseTrend } from "./ExpenseTrend.tsx";
import { FuelTrend } from "./FuelTrend.tsx";
import { Icon } from "../ui/Icon.tsx";
import { MonthPicker } from "./MonthPicker.tsx";
import { MarketPrices } from "./MarketPrices.tsx";
import { MonthlyReportPanel } from "./MonthlyReportPanel.tsx";
import { OwnershipCostView } from "./OwnershipCostView.tsx";
import { RecurringDueBanner } from "./RecurringDueBanner.tsx";
import "./ExpensesTab.css";

const SUMMARY_PERIODS = {
  month: { label: t("ExpensesTab.month"), heading: t("ExpensesTab.monthlyTotal") },
  year: { label: t("ExpensesTab.year"), heading: t("ExpensesTab.yearlyTotal") },
  all: { label: t("ExpensesTab.allTime"), heading: t("ExpensesTab.allTimeTotal") },
} satisfies Record<ExpenseSummaryPeriod, { label: string; heading: string }>;
const SUMMARY_PERIOD_OPTIONS = ["month", "year", "all"] as const;

interface ExpensesTabProps extends EmptyExpenseActionsProps {
  carName: string;
  car?: CarResponse;
  role?: OnboardingRole;
  onOpenForecast: (plan: NonNullable<MonthlySummaryResponse["forecast"]>) => void;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  onOpenWrapped: (card: WrappedCard) => void;
  month: string;
  maxMonth: string;
  summary: MonthlySummaryResponse | undefined;
  expenses: Expense[] | undefined;
  expensesError: unknown;
  onEditExpense: (...args: [expense: Expense] | [expense: FuelCompletion, heading: HTMLElement]) => void;
  onSelectCategory: (category: ExpenseCategory) => void;
  isLoading: boolean;
  summaryError: unknown;
  isOffline: boolean;
  onChangeMonth: (month: string) => void;
  onOpenReportExpense?: (id: number) => void;
  onRetry: () => void;
}

function ExpenseDonut({
  byCategory,
  totalKopecks,
  inSummary = false,
}: Pick<MonthlySummaryResponse, "byCategory" | "totalKopecks"> & { inSummary?: boolean }) {
  const largest = byCategory.reduce((a, b) => a.totalKopecks >= b.totalKopecks ? a : b);
  let offset = 0;

  return (
    <div className="expenses-donut grid place-items-center mx-auto isolate rounded-full" role="img" aria-label={inSummary ? t("ExpensesTab.expenseBreakdown") : t("ExpensesTab.spendingByCategoryPieChart")}
      aria-description={t("ExpensesTab.largestCategoryLabelAtSharePercent", { label: getCategoryMeta(largest.category).label, sharePercent: largest.sharePercent })}>
      <svg className="expenses-category-ring w-full min-w-0" viewBox="0 0 128 128" aria-hidden="true">
        <g fill="none" strokeWidth="16" transform="rotate(-90 64 64)">
          {byCategory.map((item) => {
            const start = offset;
            offset += item.totalKopecks;
            const share = item.totalKopecks / totalKopecks * 100;
            return (
              <circle
                key={item.category}
                data-category={item.category}
                cx="64"
                cy="64"
                r="54"
                pathLength="100"
                strokeDasharray={`${share} 100`}
                strokeDashoffset={-start / totalKopecks * 100}
              />
            );
          })}
        </g>
      </svg>
      <span className="expenses-donut-key z-[1] grid justify-items-center gap-1 text-content tabular-nums tnum" data-category={largest.category}>
        {!inSummary && <Icon name={largest.category} size={22} />}
        {largest.sharePercent}%
        {inSummary && <span>{getCategoryMeta(largest.category).label}</span>}
      </span>
    </div>
  );
}

function CategoryBreakdown({
  byCategory,
  totalKopecks,
  onSelectCategory,
}: Pick<MonthlySummaryResponse, "byCategory" | "totalKopecks"> & {
  onSelectCategory: (category: ExpenseCategory) => void;
}) {
  const showDonut = totalKopecks > 0 && byCategory.every((item) => item.totalKopecks >= 0);
  return (
    <div className="expenses-category-layout grid items-center gap-3 mt-3">
      {showDonut && <ExpenseDonut byCategory={byCategory} totalKopecks={totalKopecks} />}
      <ul className="expenses-list expenses-ranking">
        {byCategory.map((item) => (
          <li key={item.category} data-category={item.category}>
            <button
              type="button"
              className="expenses-category-btn grid items-center gap-2 w-full min-h-tap"
              onClick={() => onSelectCategory(item.category)}
            >
              <span className="expenses-category-glyph inline-flex size-7 flex-none items-center justify-center rounded-full" aria-hidden="true">
                <Icon name={item.category} size={17} />
              </span>
              <span>{getCategoryMeta(item.category).label}<span className="sr-only"> · {t("App.transactions")}</span></span>
              <span className="expenses-category-value grid text-end tnum">
                <strong>{formatWrappableKopecks(item.totalKopecks)}</strong>
                {showDonut && <span className="expenses-meta">{item.sharePercent === 0 ? "<1%" : `${item.sharePercent}%`}</span>}
              </span>
              <span className="chevron" aria-hidden="true">
                <Icon name="next" size={12} weight="bold" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function largestExpenses(expenses: readonly Expense[]): Expense[] {
  const top: Expense[] = [];
  for (const expense of expenses) {
    const index = top.findIndex((item) => item.amountKopecks < expense.amountKopecks);
    if (index >= 0) {
      if (top.length === 3) top.pop();
      top.splice(index, 0, expense);
    } else if (top.length < 3) {
      top.push(expense);
    }
  }
  return top;
}

// For an open month, compare the same number of calendar days. If last
// month has already run out of corresponding days, don't show a headline delta.
function monthComparisonRange(month: string, today: string) {
  const ranges = computePresetRanges("month_prev", month);
  if (month > today.slice(0, 7)) return null;
  if (ranges.to < today) return ranges;
  const compareTo = ranges.compareFrom.slice(0, 7) + today.slice(7);
  return compareTo <= ranges.compareTo ? { ...ranges, to: today, compareTo } : null;
}

export function ExpensesTab({
  carName,
  car,
  role,
  onOpenForecast,
  onOpenMaintenanceItem,
  onOpenReceipt,
  onAddExpense,
  onOpenLastOrder,
  onOpenBank,
  onOpenWrapped,
  month,
  maxMonth,
  summary,
  expenses,
  expensesError,
  onEditExpense,
  onSelectCategory,
  isLoading,
  summaryError,
  isOffline,
  onChangeMonth,
  onOpenReportExpense,
  onRetry,
}: ExpensesTabProps) {
  const [period, setPeriod] = useTabFilter("period", "month");
  const isMonthly = period === "month";
  const periodQuery = useSummaryQuery(month, !isMonthly, period);
  const monthSummary = summary?.month === month ? summary : undefined;
  const periodSummary = isMonthly ? monthSummary : periodQuery.isPlaceholderData ? undefined : periodQuery.data;
  const periodTotal = periodSummary ? formatWrappableKopecks(periodSummary.totalKopecks) : "";
  const periodError = isMonthly ? summaryError : periodQuery.error;
  const isPeriodLoading = isMonthly ? isLoading || Boolean(summary && !monthSummary) : periodQuery.isLoading || periodQuery.isPlaceholderData;
  const retryPeriod = isMonthly ? onRetry : () => void periodQuery.refetch();
  const wrapped = periodSummary && period !== "all"
    ? buildWrapped(carName, period, periodSummary)
    : null;
  const compact = useOptionalWorkspaceSession()?.platform === "mobile";
  const [mode, setMode] = useTabFilter("costMode", "cash");
  const { api: carApi, carId, currency } = useCarScope();
  const { canChangeRecord } = useGarageAccess();
  const session = useSessionQuery();
  const passport = useCarPassportQuery(mode === "ownership" && !isOffline);
  const expenseHistory = useExpenseHistoryQuery(!isOffline);
  const odometerHistory = useOdometerQuery(!isOffline);
  const allExpenses = expenseHistory.data?.items ?? expenses;
  const userCityCode = session.data?.user?.cityCode;
  const [exporting, setExporting] = useState<ExpenseExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  async function handleExport(format: ExpenseExportFormat) {
    setExporting(format);
    setExportError(null);
    try {
      await downloadExpensesExport((signal) => carApi.getAllExpenses(signal), format);
    } catch (error) {
      setExportError(getErrorMessage(error));
    } finally {
      setExporting(null);
    }
  }
  const viewedMonth = isMonthly && mode === "cash" && summary?.month === month && !summaryError ? month : null;
  useEffect(() => {
    if (viewedMonth) carApi.recordRetentionEvent({ event: "monthly_summary_viewed", month: viewedMonth });
  }, [carApi, viewedMonth]);
  const market = useMarketQuery();
  const plan = monthSummary?.forecast;
  const next = plan?.entries[0];
  const norm = periodSummary?.monthlyNorm;
  const showMonthStats = isMonthly && mode === "cash" && !periodError && Boolean(periodSummary);
  const today = todayIso();
  const ranges = showMonthStats ? monthComparisonRange(month, today) : null;
  const monthComparison = useCompareAnalyticsQuery(ranges ?? computePresetRanges("month_prev", month), Boolean(ranges));
  const candidate = !monthComparison.error ? monthComparison.data : undefined;
  // The headline amount may contain future-dated purchases, or the two
  // queries may have refreshed at different times. Compare only like totals.
  const comparison = ranges && candidate && periodSummary && candidate.previous.entryCount > 0 &&
    candidate.previous.totalKopecks > 0 && candidate.current.totalKopecks >= 0 &&
    candidate.current.totalKopecks === periodSummary.totalKopecks &&
    candidate.current.entryCount === periodSummary.entryCount &&
    periodSummary.trackingStartedOn && periodSummary.trackingStartedOn <= ranges.compareTo
      ? candidate : undefined;
  const delta = comparison ? formatSignedPercent(comparison.deltaPercent) : null;
  const fuelHistory = useFuelHistoryQuery(month);
  // Use fuel-to-fuel measurements. Fuel purchased and distance logged in a
  // calendar month can represent different intervals.
  const consumption = showMonthStats && !fuelHistory.error ? fuelHistory.data?.consumption : undefined;
  const readings = consumption?.flatMap(({ date, litersPer100Km }) =>
    date.slice(0, 7) === month && litersPer100Km !== null ? [litersPer100Km] : [],
  );
  const averageConsumption = readings?.length
    ? readings.reduce((total, value) => total + value, 0) / readings.length
    : null;
  const costPerKm = periodSummary?.costPerKmKopecks ?? null;
  const showDonut = Boolean(
    periodSummary
    && periodSummary.totalKopecks > 0
    && periodSummary.byCategory.length
    && periodSummary.byCategory.every((item) => item.totalKopecks >= 0),
  );
  const normShare = norm && norm.totalKopecks > 0 && periodSummary && periodSummary.totalKopecks >= 0
    ? Math.round(periodSummary.totalKopecks / norm.totalKopecks * 100)
    : null;
  const topExpenses = expenses && largestExpenses(expenses);

  return (
    <div className="expenses-dashboard grid grid-cols-1 min-w-0 gap-(--expenses-gap)">
      <header className="expenses-header flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="expenses-header-title">{t("ExpensesTab.expenseAnalytics")}</h2>
        <MonthPicker
          month={month}
          maxMonth={maxMonth}
          availableMonths={summary?.availableMonths}
          onChange={onChangeMonth}
        />
      </header>

      <section className="expenses-overview" aria-labelledby="expenses-month-heading">
        <div className="expenses-options">
          {compact ? <label className="calculation-picker" data-mode={mode} title={t("ExpensesTab.expenseCalculation")}>
            <Icon name="sliders" size={20} />
            <select aria-label={t("ExpensesTab.expenseCalculation")}
              value={mode} onChange={event => setMode(event.target.value === "ownership" ? "ownership" : "cash")}>
              <option value="cash">{t("ExpensesTab.payments")}</option>
              <option value="ownership">{t("ExpensesTab.ownershipCost")}</option>
            </select>
          </label> : <div className="expenses-mode items-stretch gap-4" role="group" aria-label={t("ExpensesTab.expenseCalculation")}>
            <button type="button" aria-pressed={mode === "cash"} onClick={() => setMode("cash")}>{t("ExpensesTab.payments")}</button>
            <button type="button" aria-pressed={mode === "ownership"} onClick={() => setMode("ownership")}>
              {t("ExpensesTab.ownershipCost")}
            </button>
          </div>}
          <div className="expenses-segment expenses-period" role="group" aria-label={t("ExpensesTab.summaryPeriod")}>
            {SUMMARY_PERIOD_OPTIONS.map((option) => (
              <button key={option} type="button" aria-pressed={period === option} onClick={() => setPeriod(option)}>
                {SUMMARY_PERIODS[option].label}
              </button>
            ))}
          </div>
        </div>
        {periodSummary && (Boolean(periodError) || isOffline) && (
          <div className="expenses-notice flex flex-wrap items-center" role="status">
            <p>{t("ExpensesTab.showingSavedSummary")}</p>
            {Boolean(periodError) && <button type="button" className="expenses-control" onClick={retryPeriod}>{t("ExpensesTab.retry")}</button>}
          </div>
        )}
        {(!periodSummary || mode === "ownership") && (
          <h3 id="expenses-month-heading">
            {SUMMARY_PERIODS[period].heading}
            {period === "year" && <span> · {month.slice(0, 4)}</span>}
          </h3>
        )}
        {periodSummary && mode === "ownership" ? (
          <OwnershipCostView
            cost={periodSummary.ownershipCost}
            watch={currency === "RUB" ? market.data?.watch : undefined}
            serverForecast={plan}
            onOpenMaintenanceItem={onOpenMaintenanceItem}
            carId={car?.id ?? (carId > 0 ? carId : undefined)}
            carSpec={car?.spec}
            engineSpec={passport.data?.engine}
            cityCode={userCityCode}
            fuelStats={car?.fuelStats}
            isOffline={isOffline}
          />
        ) : periodSummary ? (
          <>
            <div className="expenses-summary-hero grid items-center gap-3 mt-3 p-(--expenses-pad)">
              {showDonut && <ExpenseDonut byCategory={periodSummary.byCategory}
                totalKopecks={periodSummary.totalKopecks} inSummary />}
              <div className="expenses-summary-copy">
                <h3 id="expenses-month-heading">
                  {SUMMARY_PERIODS[period].heading}
                  {period === "year" && <span> · {month.slice(0, 4)}</span>}
                </h3>
                <p className="expenses-metric-total tnum" aria-live="polite" aria-atomic="true"
                  data-long={periodTotal.length > 13 || undefined}>
                  {periodTotal}
                </p>
                {delta && comparison && (
                  <p className="expenses-month-delta tnum" data-direction={Math.sign(comparison.deltaKopecks)}>
                    {delta} {t(month === today.slice(0, 7) ? "ExpensesTab.vsSameDaysLastMonth" : "ExpensesTab.vsLastMonth")}
                  </p>
                )}
                {normShare !== null && norm && (
                  <div className="expenses-summary-norm grid gap-1 mt-3 tnum">
                    <div className="expenses-ledger-line expenses-meta">
                      <span>{normShare}{t("ExpensesTab.ofTypical")}</span>
                      <span>{formatWrappableKopecks(norm.totalKopecks)}</span>
                    </div>
                    <div className="expenses-track" aria-hidden="true">
                      <span style={{ width: `${Math.min(normShare, 100)}%` }} />
                    </div>
                  </div>
                )}
              </div>
            </div>
            {(averageConsumption !== null || costPerKm !== null) && (
              <dl className="expenses-kpis grid gap-2 mt-3 mx-0 mb-0 tnum">
                {averageConsumption !== null && (
                  <div>
                    <dt>{readings && readings.length > 1 ? t("ExpensesTab.averageRecorded") : t("ExpensesTab.recordedConsumption")}</dt>
                    <dd>{formatConsumption(averageConsumption)}</dd>
                  </div>
                )}
                {costPerKm !== null && (
                  <div>
                    <dt>{regional.distance === "mi" ? t("ExpensesTab.costPerMile") : t("ExpensesTab.costPerKm")}</dt>
                    <dd>{formatWrappableKopecks(Math.round(costPerKm * distanceFactor), { alwaysShowKopecks: true })}{regional.distance === "mi" ? t("ExpensesTab.mi") : t("ExpensesTab.km")}</dd>
                    {periodSummary.distanceKm !== null && (
                      <dd className="expenses-meta">{t("ExpensesTab.mileage")} {formatOdometerKm(periodSummary.distanceKm)}</dd>
                    )}
                  </div>
                )}
              </dl>
            )}
            {isMonthly && periodSummary.month === month && periodSummary.reconciledAt && !periodError && (
              <p className="expenses-meta expenses-tracking-note">
                {t("ExpensesTab.reconciledWithStatementDated")} <time dateTime={periodSummary.reconciledAt}>
                  {formatDateRu(todayIso(new Date(periodSummary.reconciledAt)), 0)}
                </time>
              </p>
            )}
            {periodSummary.entryCount === 0 && (
              (() => {
                const effectiveRole: OnboardingRole = role ?? (onAddExpense || onOpenReceipt ? "owner" : "guest");
                if (effectiveRole === "owner") {
                  return (
                    <div className="onboarding-inline-empty grid gap-3">
                      <p>{t("ExpensesTab.noExpensesThisPeriodAddARecordTo")}</p>
                      <EmptyExpenseActions
                        onOpenReceipt={onOpenReceipt}
                        onOpenLastOrder={onOpenLastOrder}
                        onOpenBank={onOpenBank}
                        onAddExpense={onAddExpense}
                      />
                    </div>
                  );
                }
                if (effectiveRole === "editor") {
                  return (
                    <div className="onboarding-inline-empty grid gap-3">
                      <p>{t("ExpensesTab.noExpensesThisPeriodAddYourOwnRecords")}</p>
                      <EmptyExpenseActions onOpenReceipt={onOpenReceipt} onAddExpense={onAddExpense} />
                    </div>
                  );
                }
                return (
                  <div className="onboarding-inline-empty grid gap-3">
                    <p>{t("ExpensesTab.noExpensesThisPeriodAnalyticsAppearWhenThe")}</p>
                  </div>
                );
              })()
            )}
            {norm && (
              <p className="expenses-meta expenses-tracking-note">
                {t("ExpensesTab.typicalMonth")}{formatWrappableKopecks(norm.totalKopecks)} {t("ExpensesTab.recurring")} {formatWrappableKopecks(norm.regularKopecks)}
                {" "}{t("ExpensesTab.over")} {norm.historyMonths} {t("ExpensesTab.moServiceReserve")} {formatWrappableKopecks(norm.reserveKopecks)}
                {" "}{t("ExpensesTab.oneOff")} {formatWrappableKopecks(norm.oneOffKopecks)}
              </p>
            )}
            <dl className="expenses-metrics tnum">
              <div>
                <dt>{t("ExpensesTab.transactions")}</dt>
                <dd>{periodSummary.entryCount}</dd>
              </div>
              {costPerKm === null && (
                <div>
                  <dt>{regional.distance === "mi" ? t("ExpensesTab.costPerMile") : t("ExpensesTab.costPerKm")}</dt>
                  <dd>—</dd>
                </div>
              )}
              {costPerKm === null && periodSummary.distanceKm !== null && (
                <div>
                  <dt>{t("ExpensesTab.mileage")}</dt>
                  <dd>{formatOdometerKm(periodSummary.distanceKm)}</dd>
                </div>
              )}
              {periodSummary.totalLiters > 0 ? (
                <div>
                  <dt>{t("ExpensesTab.fuelAdded")}</dt>
                  <dd>{formatLiters(periodSummary.totalLiters)}</dd>
                </div>
              ) : null}
            </dl>
            {wrapped && period === "year" && (
              <AnnualReport key={carId + "-" + month.slice(0, 4)} summary={periodSummary} currency={currency} />
            )}
            {wrapped ? (
              <button
                type="button"
                className="wrapped-open flex items-center gap-2 min-h-tap"
                aria-haspopup="dialog"
                aria-label={period === "year" ? t("ExpensesTab.yearInReviewPeriodSummaryCard", { period: wrapped.period }) : undefined}
                onClick={() => onOpenWrapped(wrapped)}
              >
                <Icon name="layers" size={18} />
                {period === "year" ? t("ExpensesTab.yearInReview") : t("ExpensesTab.summaryCard")}
                <span>{wrapped.period}</span>
                <Icon name="next" size={12} weight="bold" />
              </button>
            ) : null}
          </>
        ) : periodError || isOffline ? (
          <div role="status" className="expenses-status">
            <p>{isOffline ? t("ExpensesTab.summaryUnavailableOffline") : t("ExpensesTab.couldNotLoadSummary")}</p>
            {periodError && !isOffline ? <p>{getErrorMessage(periodError)}</p> : null}
            <button
              type="button"
              className="expenses-control"
              onClick={retryPeriod}
            >
              {t("ExpensesTab.retry")}
            </button>
          </div>
        ) : (
          <p role="status" className="expenses-status">
            {isPeriodLoading ? t("ExpensesTab.loadingSummary") : t("ExpensesTab.summaryUnavailable")}
          </p>
        )}
      </section>

      <details className="expenses-tools">
        <summary>
          <Icon name="download" size={17} />
          {onOpenBank ? t("ExpensesTab.reportsAndImport") : t("ExpensesTab.reports")}
          <Icon name="next" size={12} weight="bold" />
        </summary>
        <div className="expenses-header-actions flex min-w-0 flex-wrap items-center gap-2">
          {onOpenBank && (
            <button type="button" className="expenses-import inline-flex items-center gap-2 min-h-[46px]" aria-label={t("ExpensesTab.uploadABankStatement")} onClick={onOpenBank}>
              <Icon name="receipt" size={17} /><span>{t("ExpensesTab.statement")}<span className="bank-label"> {t("ExpensesTab.fromBank")}</span></span>
            </button>
          )}
          <div className="expenses-export inline-flex flex-wrap gap-2" role="group" aria-label={t("ExpensesTab.downloadAllExpenses")}>
            <button
              type="button"
              className="expenses-import inline-flex items-center gap-2 min-h-[46px]"
              aria-label={t("ExpensesTab.downloadAllExpensesAsExcel")}
              disabled={exporting !== null}
              onClick={() => void handleExport("xlsx")}
            >
              <Icon name="download" size={15} /><span>{t("ExpensesTab.report")} {exporting === "xlsx" ? "Excel…" : "Excel"}</span>
            </button>
            <button
              type="button"
              className="expenses-import inline-flex items-center gap-2 min-h-[46px]"
              aria-label={t("ExpensesTab.downloadAllExpensesAsCSV")}
              disabled={exporting !== null}
              onClick={() => void handleExport("csv")}
            >
              <Icon name="download" size={15} /><span>{t("ExpensesTab.report")} {exporting === "csv" ? "CSV…" : "CSV"}</span>
            </button>
          </div>
        </div>
        {exportError ? <p role="alert" className="expenses-status">{exportError}</p> : null}
      </details>

      <RecurringDueBanner
        enabled={!isOffline && !car?.archivedAt && Boolean(car?.writesAllowed)}
      />
      {carId > 0 && expenseHistory.data && (
        <AccountingGapBanner
          carId={carId}
          expenses={expenseHistory.data.items}
          readings={odometerHistory.data?.items}
          historyTruncated={expenseHistory.data.items.length >= 100}
          onOpenBank={onOpenBank}
          onAddExpense={onAddExpense}
        />
      )}

      {mode === "ownership" && <h3 className="section-title">{t("ExpensesTab.monthlyPayments")} {formatMonthRu(month)}</h3>}
      <div className="expenses-band grid grid-cols-1 min-w-0 items-start gap-(--expenses-gap)">
        <section className="expenses-panel expenses-categories" aria-labelledby="categories-heading">
          <div className="expenses-panel-head flex flex-wrap justify-between items-center">
            <h3 id="categories-heading" className="section-title"><Icon name="layers" />{t("ExpensesTab.categories")}</h3>
            {!isMonthly ? <span className="expenses-meta">{formatMonthRu(month)}</span> : null}
          </div>
          {monthSummary && monthSummary.byCategory.length > 0 ? (
            <CategoryBreakdown
              byCategory={monthSummary.byCategory}
              totalKopecks={monthSummary.totalKopecks}
              onSelectCategory={onSelectCategory}
            />
          ) : !monthSummary && (summaryError || isOffline) ? (
            <div role="status" className="expenses-status">
              <p>{t("ExpensesTab.categoryBreakdownUnavailable")}</p>
              <button type="button" className="expenses-control" onClick={onRetry}>{t("ExpensesTab.retry")}</button>
            </div>
          ) : (
            <p role="status" className="expenses-status">
              {monthSummary ? t("ExpensesTab.noCategoryExpensesThisMonth") : t("ExpensesTab.loadingCategories")}
            </p>
          )}
        </section>
        <ExpenseTrend month={month} isOffline={isOffline} onOpenMonth={onChangeMonth} />
      </div>

      {plan && mode === "cash" && (
        <section className="expenses-panel savings" aria-labelledby="savings-heading">
          <div>
            <h3 id="savings-heading" className="section-title"><Icon name="calendar" />{t("ExpensesTab.carSavings")}</h3>
            <p className="savings-amount">
              {plan.monthlyReserveKopecks > 0 ? (
                <>{t("ExpensesTab.setAsideThisMonth")} <strong className="tnum">{formatWrappableKopecks(plan.monthlyReserveKopecks)}</strong></>
              ) : plan.incomplete ? t("ExpensesTab.addDueDatesAndPricesForAnEstimate") : t("ExpensesTab.noPlannedExpensesForTheNext3Months")}
            </p>
            {next && (
              <p className="expenses-meta">
                {t("ExpensesTab.nextTaskIs")} {next.title}, {formatDateRu(next.date)}
                {next.reason === "mileage" && ` ${t("ExpensesTab.byMileage").trim()}`}{next.reason === "overdue" && ` ${t("ExpensesTab.overdue").trim()}`}{next.amountKopecks == null && ` ${t("ExpensesTab.unpriced").trim()}`}.
                {" "}{t("ExpensesTab.reserveCovers3Months")}
              </p>
            )}
            {plan.incomplete && <p className="expenses-meta">{t("ExpensesTab.incompleteEstimateCheckPricesDatesAndMileage")}</p>}
          </div>
          <button type="button" className="expenses-control" aria-haspopup="dialog" onClick={() => onOpenForecast(plan)}>
            {t("ExpensesTab.expenseForecast")} <Icon name="next" size={12} weight="bold" />
          </button>
        </section>
      )}

      <MonthlyReportPanel month={month} onSelectMonth={onChangeMonth} isOffline={isOffline} onOpenExpense={onOpenReportExpense} />

      <FuelTrend month={month} isOffline={isOffline} expenses={allExpenses} onComplete={onEditExpense} />

      <div className="expenses-band grid grid-cols-1 min-w-0 items-start gap-(--expenses-gap)">
        <ExpenseComparison month={month} isOffline={isOffline} />
        <div className="expenses-side grid grid-cols-1 min-w-0 items-start gap-(--expenses-gap)">
          <section className="expenses-panel" aria-labelledby="expenses-largest-heading">
            <div className="expenses-panel-head flex flex-wrap justify-between items-center">
              <h3 id="expenses-largest-heading" className="section-title"><Icon name="receipt" />{t("ExpensesTab.largestExpenses")}</h3>
              {!isMonthly ? <span className="expenses-meta">{formatMonthRu(month)}</span> : null}
            </div>
            {topExpenses && (expensesError || isOffline) ? (
              <div className="expenses-notice flex flex-wrap items-center" role="status">
                <p>{t("ExpensesTab.showingSavedRecords")}</p>
                {Boolean(expensesError) && <button type="button" className="expenses-control" onClick={onRetry}>{t("ExpensesTab.retry")}</button>}
              </div>
            ) : null}
            {topExpenses?.length ? (
              <ol className="expenses-list expenses-largest">
                {topExpenses.map((expense) => (
                  <li key={expense.id}>
                    <button type="button" aria-haspopup="dialog" onClick={() => onEditExpense(expense)}>
                      <span className="expenses-entry grid min-w-0 gap-0.5">
                        <span className="expenses-category-label inline-flex items-center gap-2">
                          <span className="expenses-category-glyph inline-flex size-7 flex-none items-center justify-center rounded-full" data-category={expense.category} aria-hidden="true">
                            <Icon name={expense.category} size={14} />
                          </span>
                          {getCategoryMeta(expense.category).label}
                        </span>
                        <span className="expenses-meta">
                          <time dateTime={expense.date}>{formatExpenseDateRu(expense.date, expense.datePrecision)}</time>
                          {expense.isRefund ? t("ExpensesTab.refund") : ""}
                          {expense.comment ? ` · ${expense.comment}` : ""}
                        </span>
                      </span>
                      <span className="expenses-entry-value grid justify-items-end text-end">
                        <strong className="tnum">{formatWrappableKopecks(expense.amountKopecks, { currency: expense.ledgerCurrency })}</strong>
                        <span className="expenses-entry-action mt-1 text-secondary">
                          {t(canChangeRecord(expense.createdBy) ? "ExpenseSheet.editRecord" : "ExpenseSheet.viewExpense")}
                        </span>
                      </span>
                      <Icon name="next" size={12} weight="bold" />
                    </button>
                  </li>
                ))}
              </ol>
            ) : topExpenses ? (
              <p role="status" className="expenses-status">{t("ExpensesTab.noExpensesInTheSelectedMonth")}</p>
            ) : expensesError || isOffline ? (
              <div role="status" className="expenses-status">
                <p>{isOffline ? t("ExpensesTab.recordsUnavailableOffline") : t("ExpensesTab.couldNotLoadRecords")}</p>
                <button type="button" className="expenses-control" onClick={onRetry}>{t("ExpensesTab.retry")}</button>
              </div>
            ) : (
              <p role="status" className="expenses-status">{t("ExpensesTab.loadingRecords")}</p>
            )}
          </section>

          {car && currency === "RUB" && <MarketPrices car={car} isOffline={isOffline} query={market} />}
        </div>
      </div>
    </div>
  );
}
