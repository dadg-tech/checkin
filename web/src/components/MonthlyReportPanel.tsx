import { useEffect, useState } from "react";
import { useCarScope } from "../lib/car-scope.ts";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatConsumption, formatKopecks, formatLiters, formatOdometerKm, formatSignedPercent, formatWrappableKopecks } from "../lib/money.ts";
import { useMonthlyReportQuery } from "../lib/queries.ts";
import { CategoryIcon } from "./Icons.tsx";
import "./MonthlyReportPanel.css";

interface MonthlyReportPanelProps {
  month: string;
  onSelectMonth: (month: string) => void;
  isOffline: boolean;
  onOpenExpense?: (id: number) => void;
  onOpenMaintenanceItem?: (id: number) => void;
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

export function MonthlyReportPanel({ month, onSelectMonth, isOffline, onOpenExpense, onOpenMaintenanceItem, compact = false }: MonthlyReportPanelProps) {
  const { carId } = useCarScope();
  // Start with the server's authoritative completed month (Moscow calendar),
  // never a browser-derived previous month. Once that month is known, an
  // explicitly selected historical journal month can be requested.
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(undefined);
  const query = useMonthlyReportQuery(selectedMonth, !isOffline);
  const report = query.data;
  const completedMonth = report?.completedMonth ?? report?.month;
  useEffect(() => {
    if (!completedMonth) return;
    if (month && month < completedMonth) {
      if (selectedMonth !== month) setSelectedMonth(month);
    } else if (selectedMonth !== undefined) {
      setSelectedMonth(undefined);
    }
  }, [month, completedMonth, selectedMonth]);
  const chooseMonth = (next: string) => {
    setSelectedMonth(next === completedMonth ? undefined : next);
    onSelectMonth(next);
  };

  if (isOffline) {
    return <section className="monthly-report" aria-labelledby="monthly-report-heading">
      <h3 id="monthly-report-heading" className="section-title">{t("MonthlyReport.title")}</h3>
      <p role="status" className="monthly-report-status">{t("MonthlyReport.offline")}</p>
    </section>;
  }
  if (query.isPending) {
    return <section className="monthly-report" aria-labelledby="monthly-report-heading">
      <h3 id="monthly-report-heading" className="section-title">{t("MonthlyReport.title")}</h3>
      <p role="status" className="monthly-report-status">{t("MonthlyReport.loading")}</p>
    </section>;
  }
  if (query.isError || !report) {
    return <section className="monthly-report" aria-labelledby="monthly-report-heading">
      <h3 id="monthly-report-heading" className="section-title">{t("MonthlyReport.title")}</h3>
      <div role="status" className="monthly-report-status">
        <p>{t("MonthlyReport.unavailable")}</p>
        {query.error && <p className="monthly-report-meta">{getErrorMessage(query.error)}</p>}
        <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("MonthlyReport.retry")}</button>
      </div>
    </section>;
  }

  const currency = report.currency;
  const delta = report.current.totalKopecks - report.previous.totalKopecks;
  const previousPercent = report.previous.totalKopecks !== 0 ? Math.round(delta / Math.abs(report.previous.totalKopecks) * 100) : null;
  const categories = report.categoryChanges.filter((item) => item.currentKopecks !== 0 || item.previousKopecks !== 0);
  const history = report.history.filter((entry) => entry.entryCount > 0 || entry.sent || entry.month === report.month);
  const selectedValue = selectedMonth ?? report.month;
  const costPerKm = report.distanceCoverage.complete && report.distanceKm && report.distanceKm > 0
    ? Math.round(report.current.totalKopecks / report.distanceKm) : null;
  const plan = report.plan;
  const forecast = report.forecast.entries.slice(0, 4);
  const empty = report.current.entryCount === 0 && report.distanceKm === null;

  return <section className={"monthly-report" + (compact ? " monthly-report-compact" : "")} aria-labelledby="monthly-report-heading">
    <header className="monthly-report-head">
      <div>
        <h3 id="monthly-report-heading" className="section-title">{t("MonthlyReport.title")}</h3>
        <p className="monthly-report-meta">{formatMonthRu(report.month)}</p>
      </div>
      {(empty ? history.length > 1 : history.length > 0) && <label className="monthly-report-picker">
        <span>{t("MonthlyReport.history")}</span>
        <select value={selectedValue} aria-label={t("MonthlyReport.history")} onChange={(event) => chooseMonth(event.currentTarget.value)}>
          {history.map((entry) => <option key={entry.month} value={entry.month}>
            {formatMonthRu(entry.month)}{entry.entryCount > 0 ? " · " + formatKopecks(entry.totalKopecks, { currency }) : ""}{entry.sent ? " ✓" : ""}
          </option>)}
        </select>
      </label>}
    </header>

    {empty ? <p className="monthly-report-meta">{t("MonthlyReport.noExpenses")}</p> : <>
      <div className="monthly-report-summary">
        <div>
          <span className="monthly-report-label">{t("MonthlyReport.spent")}</span>
          <strong className="monthly-report-total tnum">{formatWrappableKopecks(report.current.totalKopecks, { currency })}</strong>
          <span className="monthly-report-meta">{t("MonthlyReport.entries", { count: report.current.entryCount })}</span>
        </div>
        <div>
          {report.previous.entryCount === 0
            ? <p className="monthly-report-meta">{t("MonthlyReport.noPrevious", { month: formatMonthRu(shiftMonthLabel(report.month)) })}</p>
            : <>
              <span className="monthly-report-label">{t("MonthlyReport.previous", { month: formatMonthRu(shiftMonthLabel(report.month)) })}</span>
              <span className="tnum">{formatKopecks(report.previous.totalKopecks, { currency })}</span>
              <span className="monthly-report-meta">{delta === 0 ? t("MonthlyReport.unchanged")
                : t("MonthlyReport.change") + " " + (delta > 0 ? "+" : "") + formatKopecks(delta, { currency })
                  + (previousPercent !== null && previousPercent !== 0 ? " (" + formatSignedPercent(previousPercent) + ")" : "")}</span>
            </>}
        </div>
      </div>

      <div className="monthly-report-metrics">
        <div>
          <span className="monthly-report-label">{t("MonthlyReport.mileage")}</span>
          {report.distanceKm !== null
            ? <span className="tnum">{formatOdometerKm(report.distanceKm)}</span>
            : <span className="monthly-report-meta">{t("MonthlyReport.mileageMissing")}</span>}
          {report.distanceKm !== null && <span className="monthly-report-meta">
            {t("MonthlyReport.coverage", {
              from: report.distanceCoverage.fromDate ? formatDateRu(report.distanceCoverage.fromDate) : "—",
              to: report.distanceCoverage.toDate ? formatDateRu(report.distanceCoverage.toDate) : "—",
            })}
            {!report.distanceCoverage.complete && " · " + t("MonthlyReport.coverageIncomplete")}
          </span>}
        </div>
        <div>
          <span className="monthly-report-label">{t("MonthlyReport.costPerKm")}</span>
          <span className="tnum">{costPerKm !== null ? formatKopecks(costPerKm, { currency, alwaysShowKopecks: true }) : "—"}</span>
        </div>
        <div>
          <span className="monthly-report-label">{t("MonthlyReport.fuel")}</span>
          {report.fuel.fillCount > 0 || report.fuel.totalLiters > 0 ? <>
            <span className="tnum">{t("MonthlyReport.fuelVolumes", { liters: formatLiters(report.fuel.totalLiters), count: report.fuel.fillCount })}</span>
            {report.fuel.missingVolumeCount > 0 && <span className="monthly-report-meta">{t("MonthlyReport.fuelMissingVolumes", { count: report.fuel.missingVolumeCount })}</span>}
            {report.fuel.consumptionLitersPer100Km != null
              ? <span className="monthly-report-meta">
                {t("MonthlyReport.consumption", { value: formatConsumption(report.fuel.consumptionLitersPer100Km) })}
                {report.fuel.consumptionIntervals > 0 ? " · " + t("MonthlyReport.consumptionIntervals", { count: report.fuel.consumptionIntervals }) : ""}
              </span>
              : <span className="monthly-report-meta">{t("MonthlyReport.consumptionMissing")}</span>}
          </> : <span className="monthly-report-meta">{t("MonthlyReport.noFuel")}</span>}
        </div>
      </div>

    </>}

    {!empty && categories.length > 0 && <div className="monthly-report-block">
      <h4>{t("MonthlyReport.categories")}</h4>
      <ul className="monthly-report-list">
        {categories.map((item) => <li key={item.category}>
          <span className="monthly-report-category"><CategoryIcon category={item.category} size={15} />{getCategoryMeta(item.category).label}</span>
          <span className="tnum">{formatKopecks(item.currentKopecks, { currency })}</span>
          <span className="monthly-report-meta tnum">
            {item.deltaPercent !== null && item.previousKopecks > 0 && item.deltaPercent !== 0
              ? formatSignedPercent(item.deltaPercent)
              : item.previousKopecks === 0 && item.currentKopecks > 0 ? t("MonthlyReport.newCategory") : ""}
          </span>
        </li>)}
      </ul>
    </div>}

    {report.largest.length > 0 && <div className="monthly-report-block">
      <h4>{t("MonthlyReport.largest")}</h4>
      <ul className="monthly-report-list">
        {report.largest.map((item) => <li key={item.expenseId}>
          <span>
            <CategoryIcon category={item.category} size={15} />
            {" "}{getCategoryMeta(item.category).label} · <time dateTime={item.date}>{shortDate(item.date)}</time>
            {item.comment ? " · " + item.comment : ""}
          </span>
          <span className="tnum">{formatKopecks(item.amountKopecks, { currency })}</span>
          {onOpenExpense
            ? <button type="button" className="monthly-report-link" onClick={() => onOpenExpense(item.expenseId)}>{t("MonthlyReport.openSource")}</button>
            : <a className="monthly-report-link" href={"?car=" + carId + "&tab=journal&expense=" + item.expenseId}>{t("MonthlyReport.openSource")}</a>}
        </li>)}
      </ul>
    </div>}

    {!empty && (plan.items.length > 0 || report.largest.length === 0) && report.current.entryCount === 0 && <p className="monthly-report-meta">{t("MonthlyReport.noExpenses")}</p>}

    {plan.items.length > 0 && <div className="monthly-report-block">
      <h4>{t("MonthlyReport.nextTasks")}</h4>
      <ul className="monthly-report-list">
        {plan.items.map((item, index) => <li key={item.date + ":" + item.title + ":" + index}>
          <span>
            {planWhen(item.date, item.end, plan.asOf)} · {item.title}
            {item.date < plan.asOf ? " · " + t("MonthlyReport.overdue") : ""}
          </span>
          <span className="tnum">{item.amountKopecks != null ? formatKopecks(item.amountKopecks, { currency }) : t("MonthlyReport.unpriced")}</span>
          {item.targetType === "maintenance" && item.targetId
            ? onOpenMaintenanceItem
              ? <button type="button" className="monthly-report-link" onClick={() => onOpenMaintenanceItem(item.targetId!)}>{t("MonthlyReport.openSource")}</button>
              : <a className="monthly-report-link" href={"?car=" + carId + "&tab=maintenance&item=" + item.targetId}>{t("MonthlyReport.openSource")}</a>
            : item.targetType === "insurance"
              ? <a className="monthly-report-link" href={"?car=" + carId + "&action=passport"}>{t("MonthlyReport.openSource")}</a>
              : item.targetType === "tires"
                ? <a className="monthly-report-link" href={"?car=" + carId + "&action=tires"}>{t("MonthlyReport.openSource")}</a>
                : null}
        </li>)}
      </ul>
      <p className="monthly-report-meta">
        {plan.unknownCount > 0 ? t("MonthlyReport.totalKnown") : t("MonthlyReport.total")}
        {" · "}{formatKopecks(plan.knownKopecks, { currency })}
      </p>
    </div>}

    {forecast.length > 0 && <div className="monthly-report-block">
      <h4>{t("MonthlyReport.forecast")}</h4>
      <ul className="monthly-report-list">
        {forecast.map((entry) => <li key={entry.itemId + ":" + entry.date + ":" + entry.reason}>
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
      <ul className="monthly-report-list">
        {history.map((entry) => <li key={entry.month}>
          <button type="button" className="monthly-report-link" onClick={() => chooseMonth(entry.month)}>{formatMonthRu(entry.month)}</button>
          <span className="tnum">{formatKopecks(entry.totalKopecks, { currency })}</span>
          <span className="monthly-report-meta">{entry.sent ? t("MonthlyReport.sent") : t("MonthlyReport.notSent")}</span>
        </li>)}
      </ul>
    </details>}
  </section>;
}

function shiftMonthLabel(month: string): string {
  const [year, raw] = month.split("-").map(Number);
  if (!year || !raw) return month;
  const date = new Date(Date.UTC(year, raw - 2, 1));
  return date.toISOString().slice(0, 7);
}
