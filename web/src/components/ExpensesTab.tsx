import { EmptyExpenseActions, type EmptyExpenseActionsProps } from "./EmptyExpenseActions.tsx";
import { useEffect, useState } from "react";
import { useCarScope } from "../lib/car-scope.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import type { CarResponse, Expense, ExpenseCategory, ExpenseSummaryPeriod, FuelCompletion, MaintenanceItem, MonthlySummaryResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, formatExpenseDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { downloadExpensesExport } from "../lib/expense-export-download.ts";
import type { ExpenseExportFormat } from "../lib/expenses-export.ts";
import { formatConsumption, formatLiters, formatOdometerKm, formatWrappableKopecks } from "../lib/money.ts";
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
import { computePresetRanges, formatSignedPercent } from "../lib/stage4.ts";
import { buildWrapped, type WrappedCard } from "../lib/wrapped.ts";
import { AccountingGapBanner } from "./AccountingGapBanner.tsx";
import { ExpenseComparison } from "./ExpenseComparison.tsx";
import { ExpenseTrend } from "./ExpenseTrend.tsx";
import { FuelTrend } from "./FuelTrend.tsx";
import { CategoryIcon, ChevronRightIcon, DownloadIcon, Icon } from "./Icons.tsx";
import { MonthPicker } from "./MonthPicker.tsx";
import { MarketPrices } from "./MarketPrices.tsx";
import { OwnershipCostView } from "./OwnershipCostView.tsx";
import { RecurringDueBanner } from "./RecurringDueBanner.tsx";
import "./ExpensesTab.css";

const SUMMARY_PERIODS = {
  month: { label: "Месяц", heading: "Итог за месяц" },
  year: { label: "Год", heading: "Итог за год" },
  all: { label: "Всё время", heading: "Итог за всё время" },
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
    <div className="expenses-donut" role="img" aria-label={inSummary ? "Структура расходов за период" : "Круговая диаграмма расходов по категориям"}
      aria-description={`Больше всего на категорию «${getCategoryMeta(largest.category).label}» — ${largest.sharePercent}%`}>
      <svg className="expenses-category-ring" viewBox="0 0 128 128" aria-hidden="true">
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
      <span className="expenses-donut-key tnum" data-category={largest.category}>
        {!inSummary && <CategoryIcon category={largest.category} size={22} />}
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
  return (
    <div className="expenses-category-layout">
      <ExpenseDonut byCategory={byCategory} totalKopecks={totalKopecks} />
      <ul className="expenses-list expenses-ranking">
        {byCategory.map((item) => (
          <li key={item.category} data-category={item.category}>
            <button
              type="button"
              className="expenses-category-btn"
              onClick={() => onSelectCategory(item.category)}
            >
              <span className="expenses-category-glyph" aria-hidden="true">
                <CategoryIcon category={item.category} size={17} />
              </span>
              <span>{getCategoryMeta(item.category).label}</span>
              <span className="expenses-category-value tnum">
                <strong>{formatWrappableKopecks(item.totalKopecks)}</strong>
                <span className="expenses-meta">
                  {item.sharePercent === 0 ? "<1%" : `${item.sharePercent}%`}
                </span>
              </span>
              <span className="chevron" aria-hidden="true">
                <ChevronRightIcon />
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
  onRetry,
}: ExpensesTabProps) {
  const [period, setPeriod] = useTabFilter("period", "month");
  const isMonthly = period === "month";
  const periodQuery = useSummaryQuery(month, !isMonthly, period);
  const periodSummary = isMonthly ? summary : periodQuery.data;
  const periodTotal = periodSummary ? formatWrappableKopecks(periodSummary.totalKopecks) : "";
  const periodError = isMonthly ? summaryError : periodQuery.error;
  const isPeriodLoading = isMonthly ? isLoading : periodQuery.isLoading;
  const isPeriodPlaceholder = isMonthly
    ? Boolean(summary && summary.month !== month)
    : periodQuery.isPlaceholderData;
  const wrapped = periodSummary && period !== "all" && !periodError && !isPeriodPlaceholder
    ? buildWrapped(carName, period, periodSummary)
    : null;
  const [mode, setMode] = useTabFilter("costMode", "cash");
  const { api: carApi, carId } = useCarScope();
  const session = useSessionQuery();
  const passport = useCarPassportQuery(mode === "ownership" && !isOffline);
  const expenseHistory = useExpenseHistoryQuery(!isOffline);
  const odometerHistory = useOdometerQuery(!isOffline);
  const allExpenses = expenseHistory.data?.items ?? expenses;
  const userCityCode = session.data?.user?.cityCode || session.data?.user?.suggestedCityCode;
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
  const plan = summary?.forecast;
  const next = plan?.entries[0];
  const norm = periodSummary?.monthlyNorm;
  const showMonthStats = isMonthly && mode === "cash" && !periodError && !isPeriodPlaceholder && Boolean(periodSummary);
  const monthComparison = useCompareAnalyticsQuery(computePresetRanges("month_prev", month), showMonthStats);
  const comparison = showMonthStats && !monthComparison.error ? monthComparison.data : undefined;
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
    <div className="expenses-dashboard">
      <header className="expenses-header">
        <h2 className="expenses-header-title">Аналитика расходов</h2>
        <MonthPicker
          month={month}
          maxMonth={maxMonth}
          availableMonths={summary?.availableMonths}
          onChange={onChangeMonth}
        />
        <div className="expenses-header-actions">
          {onOpenBank && (
            <button type="button" className="expenses-import" aria-label="Загрузить выписку из банка" onClick={onOpenBank}>
              <Icon name="receipt" size={17} /><span>Выписка<span className="bank-label"> из банка</span></span>
            </button>
          )}
          <div className="expenses-export" role="group" aria-label="Скачать все расходы">
            <button
              type="button"
              className="expenses-import"
              aria-label="Скачать все расходы в Excel"
              disabled={exporting !== null}
              onClick={() => void handleExport("xlsx")}
            >
              <DownloadIcon size={15} /><span>{exporting === "xlsx" ? "Excel…" : "Excel"}</span>
            </button>
            <button
              type="button"
              className="expenses-import"
              aria-label="Скачать все расходы в CSV"
              disabled={exporting !== null}
              onClick={() => void handleExport("csv")}
            >
              <DownloadIcon size={15} /><span>{exporting === "csv" ? "CSV…" : "CSV"}</span>
            </button>
          </div>
        </div>
      </header>
      {exportError ? <p role="alert" className="expenses-status">{exportError}</p> : null}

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

      <section className="expenses-overview" aria-labelledby="expenses-month-heading">
        <div className="expenses-options">
          <div className="expenses-mode" role="group" aria-label="Расчёт расходов">
            <button type="button" aria-pressed={mode === "cash"} onClick={() => setMode("cash")}>По оплате</button>
            <button type="button" aria-pressed={mode === "ownership"} onClick={() => setMode("ownership")}>
              Стоимость владения
            </button>
          </div>
          <div className="expenses-segment expenses-period" role="group" aria-label="Период сводки">
            {SUMMARY_PERIOD_OPTIONS.map((option) => (
              <button key={option} type="button" aria-pressed={period === option} onClick={() => setPeriod(option)}>
                {SUMMARY_PERIODS[option].label}
              </button>
            ))}
          </div>
        </div>
        {(!periodSummary || mode === "ownership") && (
          <h3 id="expenses-month-heading">
            {SUMMARY_PERIODS[period].heading}
            {period === "year" && <span> · {month.slice(0, 4)}</span>}
          </h3>
        )}
        {periodSummary && mode === "ownership" ? (
          <OwnershipCostView
            cost={periodSummary.ownershipCost}
            watch={market.data?.watch}
            serverForecast={summary?.forecast}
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
            <div className="expenses-summary-hero">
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
                    {delta} к предыдущему месяцу
                  </p>
                )}
                {normShare !== null && norm && (
                  <div className="expenses-summary-norm tnum">
                    <div className="expenses-ledger-line expenses-meta">
                      <span>{normShare}% от нормы</span>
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
              <dl className="expenses-kpis tnum">
                {averageConsumption !== null && (
                  <div>
                    <dt>{readings && readings.length > 1 ? "Средний по замерам" : "Расход по замеру"}</dt>
                    <dd>{formatConsumption(averageConsumption)}</dd>
                  </div>
                )}
                {costPerKm !== null && (
                  <div>
                    <dt>Стоимость км</dt>
                    <dd>{formatWrappableKopecks(costPerKm, { alwaysShowKopecks: true })}/км</dd>
                    {periodSummary.distanceKm !== null && (
                      <dd className="expenses-meta">Пробег {formatOdometerKm(periodSummary.distanceKm)}</dd>
                    )}
                  </div>
                )}
              </dl>
            )}
            {isMonthly && periodSummary.month === month && periodSummary.reconciledAt && !periodError && (
              <p className="expenses-meta expenses-tracking-note">
                Сверено по выписке от <time dateTime={periodSummary.reconciledAt}>
                  {formatDateRu(todayIso(new Date(periodSummary.reconciledAt)), 0)}
                </time>
              </p>
            )}
            {periodSummary.entryCount === 0 && (
              (() => {
                const effectiveRole: OnboardingRole = role ?? (onAddExpense || onOpenReceipt ? "owner" : "guest");
                if (effectiveRole === "owner") {
                  return (
                    <div className="onboarding-inline-empty">
                      <p>Пока нет расходов за этот период. Добавьте первую запись, чтобы увидеть структуру трат.</p>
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
                    <div className="onboarding-inline-empty">
                      <p>Пока нет расходов за этот период. Вы можете добавить свои записи по этой машине.</p>
                      <EmptyExpenseActions onOpenReceipt={onOpenReceipt} onAddExpense={onAddExpense} />
                    </div>
                  );
                }
                return (
                  <div className="onboarding-inline-empty">
                    <p>Пока нет расходов за этот период. В режиме просмотра аналитика появится, когда владелец добавит записи.</p>
                  </div>
                );
              })()
            )}
            {norm && (
              <p className="expenses-meta expenses-tracking-note">
                Норма месяца ~{formatWrappableKopecks(norm.totalKopecks)} = регулярные {formatWrappableKopecks(norm.regularKopecks)}
                {" "}за {norm.historyMonths} мес. + резерв на ТО {formatWrappableKopecks(norm.reserveKopecks)}
                {" "}· разовые {formatWrappableKopecks(norm.oneOffKopecks)}
              </p>
            )}
            <dl className="expenses-metrics tnum">
              <div>
                <dt>Операций</dt>
                <dd>{periodSummary.entryCount}</dd>
              </div>
              {costPerKm === null && (
                <div>
                  <dt>Стоимость км</dt>
                  <dd>—</dd>
                </div>
              )}
              {costPerKm === null && periodSummary.distanceKm !== null && (
                <div>
                  <dt>Пробег</dt>
                  <dd>{formatOdometerKm(periodSummary.distanceKm)}</dd>
                </div>
              )}
              {periodSummary.totalLiters > 0 ? (
                <div>
                  <dt>Заправлено</dt>
                  <dd>{formatLiters(periodSummary.totalLiters)}</dd>
                </div>
              ) : null}
            </dl>
            {wrapped ? (
              <button
                type="button"
                className="wrapped-open"
                aria-haspopup="dialog"
                aria-label={period === "year" ? `Итоги года · ${wrapped.period} · Карточка итогов` : undefined}
                onClick={() => onOpenWrapped(wrapped)}
              >
                <Icon name="layers" size={18} />
                {period === "year" ? "Итоги года" : "Карточка итогов"}
                <span>{wrapped.period}</span>
                <ChevronRightIcon />
              </button>
            ) : null}
          </>
        ) : periodError || isOffline ? (
          <div role="status" className="expenses-status">
            <p>{isOffline ? "Сводка недоступна без сети" : "Не удалось загрузить сводку"}</p>
            {periodError && !isOffline ? <p>{getErrorMessage(periodError)}</p> : null}
            <button
              type="button"
              className="expenses-control"
              onClick={isMonthly ? onRetry : () => void periodQuery.refetch()}
            >
              Повторить
            </button>
          </div>
        ) : (
          <p role="status" className="expenses-status">
            {isPeriodLoading ? "Загружаем сводку…" : "Сводка недоступна"}
          </p>
        )}
      </section>

      {plan && mode === "cash" && (
        <section className="expenses-panel savings" aria-labelledby="savings-heading">
          <div>
            <h3 id="savings-heading" className="section-title"><Icon name="calendar" />Копилка авто</h3>
            <p className="savings-amount">
              {plan.monthlyReserveKopecks > 0 ? (
                <>Отложите в этом месяце <strong className="tnum">{formatWrappableKopecks(plan.monthlyReserveKopecks)}</strong></>
              ) : plan.incomplete ? "Для расчёта нужны сроки и цены работ" : "На ближайшие 3 месяца трат по плану нет"}
            </p>
            {next && (
              <p className="expenses-meta">
                Ближайшее дело — {next.title}, {formatDateRu(next.date)}
                {next.reason === "mileage" && " по пробегу"}{next.reason === "overdue" && " · просрочено"}{next.amountKopecks == null && " · без цены"}.
                {" "}Резерв рассчитан на 3 месяца.
              </p>
            )}
            {plan.incomplete && <p className="expenses-meta">Оценка неполная. Проверьте цены, сроки и пробег.</p>}
          </div>
          <button type="button" className="expenses-control" aria-haspopup="dialog" onClick={() => onOpenForecast(plan)}>
            Прогноз расходов <ChevronRightIcon />
          </button>
        </section>
      )}

      {mode === "ownership" && <h3 className="section-title">Платежи за месяц · {formatMonthRu(month)}</h3>}
      <div className="expenses-band">
        <ExpenseTrend month={month} isOffline={isOffline} onOpenMonth={onChangeMonth} />
        <section className="expenses-panel expenses-categories" aria-labelledby="categories-heading">
          <div className="expenses-panel-head">
            <h3 id="categories-heading" className="section-title"><Icon name="layers" />Категории</h3>
            {!isMonthly ? <span className="expenses-meta">{formatMonthRu(month)}</span> : null}
          </div>
          {summary && summary.byCategory.length > 0 && summary.totalKopecks > 0 ? (
            <CategoryBreakdown
              byCategory={summary.byCategory}
              totalKopecks={summary.totalKopecks}
              onSelectCategory={onSelectCategory}
            />
          ) : (
            <p role="status" className="expenses-status">
              {summary ? "За месяц нет расходов по категориям" :
                isLoading && !isOffline ? "Загружаем категории…" : "Разбивка по категориям недоступна"}
            </p>
          )}
        </section>
      </div>

      <FuelTrend month={month} isOffline={isOffline} expenses={allExpenses} onComplete={onEditExpense} />

      <div className="expenses-band">
        <ExpenseComparison month={month} isOffline={isOffline} />
        <div className="expenses-side">
          <section className="expenses-panel" aria-labelledby="expenses-largest-heading">
            <div className="expenses-panel-head">
              <h3 id="expenses-largest-heading" className="section-title"><Icon name="receipt" />Крупнейшие расходы</h3>
              {!isMonthly ? <span className="expenses-meta">{formatMonthRu(month)}</span> : null}
            </div>
            {topExpenses?.length ? (
              <ol className="expenses-list expenses-largest">
                {topExpenses.map((expense) => (
                  <li key={expense.id}>
                    <button type="button" onClick={() => onEditExpense(expense)}>
                      <span className="expenses-entry">
                        <span className="expenses-category-label">
                          <span className="expenses-category-glyph" data-category={expense.category} aria-hidden="true">
                            <CategoryIcon category={expense.category} size={14} />
                          </span>
                          {getCategoryMeta(expense.category).label}
                        </span>
                        <span className="expenses-meta">
                          <time dateTime={expense.date}>{formatExpenseDateRu(expense.date, expense.datePrecision)}</time>
                          {expense.isRefund ? " · Возврат" : ""}
                          {expense.comment ? ` · ${expense.comment}` : ""}
                        </span>
                      </span>
                      <strong className="tnum">{formatWrappableKopecks(expense.amountKopecks)}</strong>
                      <ChevronRightIcon />
                    </button>
                  </li>
                ))}
              </ol>
            ) : topExpenses ? (
              <p role="status" className="expenses-status">Нет расходов за выбранный месяц</p>
            ) : expensesError || isOffline ? (
              <div role="status" className="expenses-status">
                <p>{isOffline ? "Записи недоступны без сети" : "Не удалось загрузить записи"}</p>
                <button type="button" className="expenses-control" onClick={onRetry}>Повторить</button>
              </div>
            ) : (
              <p role="status" className="expenses-status">Загружаем записи…</p>
            )}
          </section>

          {car && <MarketPrices car={car} isOffline={isOffline} query={market} />}
        </div>
      </div>
    </div>
  );
}
