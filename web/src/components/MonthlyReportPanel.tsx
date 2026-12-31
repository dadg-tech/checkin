import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Expense, MaintenanceItem, MonthlyReportResponse } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { language, t } from "../lib/i18n.ts";
import { reportTasks } from "../lib/monthly-report.ts";
import { formatConsumption, formatKopecks, formatLiters, formatOdometerKm, formatSignedPercent, formatWrappableKopecks } from "../lib/money.ts";
import { useMaintenanceQuery, useMonthlyReportQuery } from "../lib/queries.ts";
import { distanceFactor, regional } from "../lib/regional.ts";
import { Icon } from "../ui/Icon.tsx";
import "./MonthlyReportPanel.css";

interface MonthlyReportPanelProps {
  isOffline: boolean;
  onOpenExpense?: (expense: Expense, opener: HTMLElement) => void;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  compact?: boolean;
}

function shortDate(iso: string): string {
  return formatDateRu(iso);
}

function planWhen(date: string, end: string | undefined, asOf: string): string {
  if (end) {
    if (date < asOf) return t("MonthlyReport.until") + " " + shortDate(end);
    return shortDate(date) + "–" + shortDate(end);
  }
  return shortDate(date);
}

function ReportDetails({ compact, children }: { compact: boolean; children: ReactNode }) {
  if (!compact) return <>{children}</>;
  return <details className="monthly-report-details">
    <summary>{t("MonthlyReportPanel.reportDetails")}<Icon name="chevron-down" size={16} /></summary>
    <div>{children}</div>
  </details>;
}

function ExpenseSource({ id, description, offline, onOpen }: {
  id: number; description: string; offline: boolean; onOpen: NonNullable<MonthlyReportPanelProps["onOpenExpense"]>;
}) {
  const { api } = useCarScope();
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"loading" | "failed">();
  useEffect(() => () => pending.current?.abort(), []);
  async function open(button: HTMLButtonElement) {
    if (pending.current || offline) return;
    const request = new AbortController();
    pending.current = request;
    setStatus("loading");
    try {
      const expense = await api.getExpense(id, request.signal);
      if (request.signal.aborted || !button.isConnected) return;
      setStatus(undefined);
      if (button.closest("details")?.open !== false) onOpen(expense, button);
    } catch {
      if (!request.signal.aborted) setStatus("failed");
    } finally {
      pending.current = null;
    }
  }
  const label = status === "failed" ? t("MonthlyReport.retry") : t("MonthlyReport.openSource");
  return <>
    <button type="button" className="monthly-report-link" aria-haspopup="dialog" disabled={offline}
      aria-busy={status === "loading"} aria-disabled={offline || status === "loading"}
      aria-label={label + " · " + description} onClick={event => void open(event.currentTarget)}>{label}</button>
    {(offline || status) && <p className="monthly-report-meta col-span-full" role="status">
      {offline ? t("MoneyExpenseDetails.thisExpenseIsUnavailableOffline") : status === "loading" ? t("App.loading") : t("ServiceWork.expenseUnavailable")}
    </p>}
  </>;
}

function MaintenanceSource({ id, description, offline, onOpen }: {
  id: number; description: string; offline: boolean; onOpen: (item: MaintenanceItem) => void;
}) {
  const query = useMaintenanceQuery(false);
  const [status, setStatus] = useState<"loading" | "missing" | "failed">();
  const cached = query.data?.items.find(entry => entry.id === id);
  async function open(button: HTMLButtonElement) {
    if (status === "loading") return;
    button.focus({ preventScroll: true });
    if (cached) {
      setStatus(undefined);
      onOpen(cached);
      return;
    }
    setStatus("loading");
    const result = await query.refetch({ cancelRefetch: false });
    if (!button.isConnected) return;
    const item = result.data?.items.find(entry => entry.id === id);
    if (!item) {
      setStatus(result.isError ? "failed" : "missing");
      return;
    }
    setStatus(undefined);
    if (button.closest("details")?.open !== false) {
      button.focus({ preventScroll: true });
      onOpen(item);
    }
  }
  const paused = !cached && (offline || query.isPaused);
  const label = status === "missing" || status === "failed" ? t("MonthlyReport.retry") : t("MonthlyReport.openSource");
  return <div className="col-span-full">
    <button type="button" className="monthly-report-link" disabled={paused} aria-haspopup="dialog"
      aria-disabled={paused || status === "loading"} aria-busy={status === "loading"}
      aria-label={label + " · " + description} onClick={event => void open(event.currentTarget)}>{label}</button>
    {!cached && (paused || status) && <p role="status" className="monthly-report-meta">
      {paused ? t("Expenses.noInternetConnection") : status === "loading" ? t("OwnershipSheet.loadingMaintenancePlan")
        : status === "missing" ? t("MonthlyReportPanel.sourceMissing") : t("MonthlyReportPanel.sourceFailed")}
    </p>}
  </div>;
}

export function MonthlyReportPanel({ isOffline, onOpenExpense, onOpenMaintenanceItem, compact = false }: MonthlyReportPanelProps) {
  const { carId } = useCarScope();
  // An omitted month follows the server's completed month (Moscow calendar).
  const [selectedMonth, setSelectedMonth] = useState<string>();
  const query = useMonthlyReportQuery(selectedMonth, !isOffline);
  const [lastReport, setLastReport] = useState<MonthlyReportResponse>();
  useEffect(() => {
    if (query.data) setLastReport(query.data);
  }, [query.data]);
  const report = query.data ?? lastReport;
  const offline = isOffline || query.isPaused;
  const completedMonth = report?.completedMonth ?? report?.month;
  const chooseMonth = (next: string) => {
    const requested = next === completedMonth ? undefined : next;
    if (requested === selectedMonth && query.isError) void query.refetch();
    else setSelectedMonth(requested);
  };

  const retry = <button type="button" className="expenses-control" disabled={offline || query.isFetching}
    onClick={() => void query.refetch()}>{t("MonthlyReport.retry")}</button>;
  if (!report) {
    return <section className="monthly-report" aria-labelledby="monthly-report-heading">
      <h3 id="monthly-report-heading" className="section-title">{t("MonthlyReport.title")}</h3>
      <div role="status" className="monthly-report-status grid gap-2">
        <p>{offline ? t("MonthlyReport.offline") : query.isPending ? t("MonthlyReport.loading") : t("MonthlyReport.unavailable")}</p>
        {(offline || query.isError) && retry}
      </div>
    </section>;
  }

  const currency = report.currency;
  const sourceDescription = (title: string, date: string, amount?: number | null) =>
    [title, shortDate(date), amount == null ? t("MonthlyReport.unpriced") : formatKopecks(amount, { currency })].join(" · ");
  const delta = report.current.totalKopecks - report.previous.totalKopecks;
  const previousPercent = report.previous.totalKopecks !== 0 ? Math.round(delta / Math.abs(report.previous.totalKopecks) * 100) : null;
  const categories = report.categoryChanges.filter((item) => item.currentKopecks !== 0 || item.previousKopecks !== 0);
  const history = report.history.filter((entry) => entry.entryCount > 0 || entry.sent || entry.month === report.month || entry.month === completedMonth);
  const reportMonth = formatMonthRu(report.month);
  const requestedMonth = selectedMonth ?? report.completedMonth;
  const costLabel = regional.distance === "mi" ? t("MonthlyReportPanel.costPerMile") : t("MonthlyReport.costPerKm");
  const costPerUnit = report.distanceCoverage.complete && report.distanceKm && report.distanceKm > 0
    ? Math.round(report.current.totalKopecks * distanceFactor / report.distanceKm) : null;
  const plan = report.plan;
  const { planned, forecast } = reportTasks(plan.items, report.forecast.entries);
  const empty = report.current.entryCount === 0 && report.distanceKm === null;

  const showPicker = history.length > (empty ? 1 : 0);
  const hasFuel = report.fuel.fillCount > 0 || report.fuel.totalLiters > 0;
  const { fromDate, toDate, complete } = report.distanceCoverage;
  const hasDetails = !empty || plan.items.length > 0 || forecast.length > 0 || report.largest.length > 0;

  return <section className={"monthly-report" + (compact ? " monthly-report-compact" : "")} aria-labelledby="monthly-report-heading">
    <header className="monthly-report-head flex flex-wrap items-center justify-between gap-3">
      <h3 id="monthly-report-heading" className="section-title">
        {compact ? <>{t("MonthlyReportPanel.reportFor")} {language === "ru" ? reportMonth.toLocaleLowerCase("ru") : reportMonth}
          {showPicker && <Icon name="chevron-down" size={16} />}</> : t("MonthlyReport.title")}
      </h3>
      {showPicker ? <label className="monthly-report-picker grid gap-1">
        <select value={report.month} aria-label={t("MonthlyReport.history")} onChange={(event) => chooseMonth(event.currentTarget.value)}>
          {history.map(entry => <option key={entry.month} value={entry.month}>{formatMonthRu(entry.month)}</option>)}
        </select>
      </label> : !compact && <span className="monthly-report-meta">{reportMonth}</span>}
    </header>
    {(offline || query.isError || query.isPending) && <div role="status" className="monthly-report-status grid gap-2">
      <p>{offline ? t("Expenses.noInternetConnection") : query.isPending ? t("MonthlyReport.loading") : t("MonthlyReport.unavailable")}
        {" "}{requestedMonth !== report.month && t("MonthlyReportPanel.requestedMonth", { month: formatMonthRu(requestedMonth) }) + " "}
        {t("MonthlyReportPanel.showingMonth", { month: reportMonth })}</p>
      {(query.isError || (offline && requestedMonth !== report.month)) && retry}
    </div>}
    {report.month === completedMonth && <p className="monthly-report-meta m-0">{t("MonthlyReportPanel.lastCompleted")}</p>}

    {empty ? <p className="monthly-report-meta">{t("MonthlyReport.noExpenses")}</p> : <>
      <div className="monthly-report-summary">
        <div>
          <span className="monthly-report-label">{t("MonthlyReport.spent")}</span>
          <strong className="monthly-report-total tnum">{formatWrappableKopecks(report.current.totalKopecks, { currency })}</strong>
          <span className="monthly-report-meta">{t("MonthlyReport.entries", { count: report.current.entryCount })}</span>
        </div>
        {report.previous.entryCount > 0 && <div>
          <span className="monthly-report-label">{t("MonthlyReport.previous", { month: formatMonthRu(shiftMonthLabel(report.month)) })}</span>
          <span className="tnum">{formatKopecks(report.previous.totalKopecks, { currency })}</span>
          <span className="monthly-report-meta">{delta === 0 ? t("MonthlyReport.unchanged")
            : t("MonthlyReport.change") + " " + (delta > 0 ? "+" : "") + formatKopecks(delta, { currency })
              + (previousPercent !== null && previousPercent !== 0 ? " (" + formatSignedPercent(previousPercent) + ")" : "")}</span>
        </div>}
      </div>

      {(report.distanceKm !== null || hasFuel) && <div className="monthly-report-metrics">
        {report.distanceKm !== null && <div>
          <span className="monthly-report-label">{complete ? t("MonthlyReport.mileage") : t("MonthlyReportPanel.partialMonthDistance")}</span>
          <span className="tnum">{formatOdometerKm(report.distanceKm)}</span>
        </div>}
        {costPerUnit !== null && <div>
          <span className="monthly-report-label">{costLabel}</span>
          <span className="tnum">{formatKopecks(costPerUnit, { currency, alwaysShowKopecks: true })}</span>
        </div>}
        {hasFuel && <div>
          <span className="monthly-report-label">{t("MonthlyReport.fuel")}</span>
          <span className="tnum">{t("MonthlyReport.fuelVolumes", { liters: formatLiters(report.fuel.totalLiters), count: report.fuel.fillCount })}</span>
          {report.fuel.missingVolumeCount > 0 && <span className="monthly-report-meta">{t("MonthlyReport.fuelMissingVolumes", { count: report.fuel.missingVolumeCount })}</span>}
          {report.fuel.consumptionLitersPer100Km != null && <span className="monthly-report-meta">
            {t("MonthlyReport.consumption", { value: formatConsumption(report.fuel.consumptionLitersPer100Km) })}
            {report.fuel.consumptionIntervals > 0 ? " · " + t("MonthlyReport.consumptionIntervals", { count: report.fuel.consumptionIntervals }) : ""}
          </span>}
        </div>}
      </div>}
    </>}

    {hasDetails && <ReportDetails key={report.month} compact={compact}>
      {!empty && <div className="monthly-report-notes monthly-report-meta">
        {report.previous.entryCount === 0 && <p>{t("MonthlyReport.noPrevious", { month: formatMonthRu(shiftMonthLabel(report.month)) })}</p>}
        {report.distanceKm === null ? <p>{t("MonthlyReport.mileageMissing")}</p> : <>
          {fromDate && toDate && <p>{t("MonthlyReport.coverage", { from: formatDateRu(fromDate), to: formatDateRu(toDate) })}</p>}
          {!complete && <p>{costLabel} · {t("MonthlyReport.coverageIncomplete")}</p>}
        </>}
        {!hasFuel ? <p>{t("MonthlyReport.noFuel")}</p>
          : report.fuel.consumptionLitersPer100Km == null && <p>{t("MonthlyReport.consumptionMissing")}</p>}
      </div>}

      {!empty && categories.length > 0 && <div className="monthly-report-block grid gap-2">
        <h4>{t("MonthlyReport.categories")}</h4>
        <ul className="monthly-report-list grid gap-2">
          {categories.map((item) => <li key={item.category}>
            <span className="monthly-report-category inline-flex items-center gap-1"><Icon name={item.category} size={15} />{getCategoryMeta(item.category).label}</span>
            <span className="tnum">{formatKopecks(item.currentKopecks, { currency })}</span>
            <span className="monthly-report-meta tnum">
              {item.deltaPercent !== null && item.previousKopecks > 0 && item.deltaPercent !== 0
                ? formatSignedPercent(item.deltaPercent)
                : item.previousKopecks === 0 && item.currentKopecks > 0 ? t("MonthlyReport.newCategory") : ""}
            </span>
          </li>)}
        </ul>
      </div>}

      {report.largest.length > 0 && <div className="monthly-report-block grid gap-2">
        <h4>{t("MonthlyReport.largest")}</h4>
        <ul className="monthly-report-list grid gap-2">
          {report.largest.map((item) => {
            const description = sourceDescription(item.comment || getCategoryMeta(item.category).label, item.date, item.amountKopecks);
            return <li key={item.expenseId}>
              <span>
                <Icon name={item.category} size={15} />
                {" "}{getCategoryMeta(item.category).label} · <time dateTime={item.date}>{shortDate(item.date)}</time>
                {item.comment ? " · " + item.comment : ""}
              </span>
              <span className="tnum">{formatKopecks(item.amountKopecks, { currency })}</span>
              {onOpenExpense
                ? <ExpenseSource id={item.expenseId} description={description} offline={offline} onOpen={onOpenExpense} />
                : <a className="monthly-report-link" aria-label={t("MonthlyReport.openSource") + " · " + description}
                    href={"?car=" + carId + "&tab=journal&expense=" + item.expenseId}>{t("MonthlyReport.openSource")}</a>}
            </li>;
          })}
        </ul>
      </div>}

      {!empty && (plan.items.length > 0 || report.largest.length === 0) && report.current.entryCount === 0 && <p className="monthly-report-meta">{t("MonthlyReport.noExpenses")}</p>}

      {plan.items.length > 0 && <div className="monthly-report-block grid gap-2">
        <h4>{t("MonthlyReport.nextTasks")}</h4>
        <ul className="monthly-report-list grid gap-2">
          {planned.map(({ item, forecast: estimate }, index) => {
            const description = sourceDescription(item.title, item.date, item.amountKopecks);
            const label = t("MonthlyReport.openSource") + " · " + description;
            return <li key={item.date + ":" + item.title + ":" + index}>
              <span>
                {item.title}
                <span className="monthly-report-meta block">
                  {t("MonthlyReportPanel.planned", { date: planWhen(item.date, item.end, plan.asOf) })}
                  {estimate && estimate.date !== item.date && <>
                    {" · "}{t("MonthlyReportPanel.forecast", { date: shortDate(estimate.date) })}
                    {estimate.reason === "mileage" && " " + t("MonthlyReport.byMileage")}
                    {estimate.reason === "overdue" && " · " + t("MonthlyReport.overdue")}
                  </>}
                </span>
                {item.date < plan.asOf ? " · " + t("MonthlyReport.overdue") : ""}
              </span>
              <span className="tnum">{item.amountKopecks != null ? formatKopecks(item.amountKopecks, { currency }) : t("MonthlyReport.unpriced")}</span>
              {item.targetType === "maintenance" && item.targetId
                ? onOpenMaintenanceItem
                  ? <MaintenanceSource id={item.targetId} description={description} offline={offline} onOpen={onOpenMaintenanceItem} />
                  : <a className="monthly-report-link" aria-label={label} href={"?car=" + carId + "&tab=maintenance&item=" + item.targetId}>{t("MonthlyReport.openSource")}</a>
                : item.targetType === "insurance"
                  ? <a className="monthly-report-link" aria-label={label} href={"?car=" + carId + "&action=passport"}>{t("MonthlyReport.openSource")}</a>
                  : item.targetType === "tires"
                    ? <a className="monthly-report-link" aria-label={label} href={"?car=" + carId + "&action=tires"}>{t("MonthlyReport.openSource")}</a>
                    : null}
            </li>;
          })}
        </ul>
        <p className="monthly-report-meta">
          {plan.unknownCount > 0 ? t("MonthlyReport.totalKnown") : t("MonthlyReport.total")}
          {" · "}{formatKopecks(plan.knownKopecks, { currency })}
        </p>
      </div>}

      {forecast.length > 0 && <div className="monthly-report-block grid gap-2">
        <h4>{t("MonthlyReport.forecast")}</h4>
        <ul className="monthly-report-list grid gap-2">
          {forecast.map((entry) => <li key={entry.itemId + ":" + entry.date + ":" + entry.reason + ":" + entry.title}>
            <span>
              {entry.reason === "overdue" ? t("MonthlyReport.overdue") : shortDate(entry.date)}
              {entry.reason === "mileage" ? " " + t("MonthlyReport.byMileage") : ""} · {entry.title}
            </span>
            <span className="tnum">{entry.amountKopecks != null ? formatKopecks(entry.amountKopecks, { currency }) : t("MonthlyReport.unpriced")}</span>
          </li>)}
        </ul>
      </div>}

      {!empty && history.length > 0 && <details className="monthly-report-history">
        <summary>{t("MonthlyReport.history")}</summary>
        <ul className="monthly-report-list grid gap-2">
          {history.map((entry) => <li key={entry.month}>
            <button type="button" className="monthly-report-link" onClick={() => chooseMonth(entry.month)}>{formatMonthRu(entry.month)}</button>
            <span className="tnum">{formatKopecks(entry.totalKopecks, { currency })}</span>
            <span className="monthly-report-meta">{entry.sent ? t("MonthlyReport.sent") : t("MonthlyReport.notSent")}</span>
          </li>)}
        </ul>
      </details>}
    </ReportDetails>}
  </section>;
}

function shiftMonthLabel(month: string): string {
  const [year, raw] = month.split("-").map(Number);
  if (!year || !raw) return month;
  const date = new Date(Date.UTC(year, raw - 2, 1));
  return date.toISOString().slice(0, 7);
}
