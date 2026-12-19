import { useId, useMemo, useState } from "react";
import type { Expense } from "@shared/types";
import { formatDateRu } from "../lib/date.ts";
import { analyzeFuelStations, type FuelGroupAggregate } from "../lib/fuel-stations.ts";
import { formatConsumption, formatKopecks, formatLiters } from "../lib/money.ts";
import "./FuelStationsPanel.css";

type BreakdownMode = "brand" | "grade";

const pluralRules = new Intl.PluralRules("ru");

function formatFillCount(count: number): string {
  const form = pluralRules.select(count);
  const noun = form === "one" ? "заправка" : form === "few" ? "заправки" : "заправок";
  return `${count} ${noun}`;
}

function formatPercentNumber(value: number): string {
  const text = Math.abs(value).toFixed(1).replace(".", ",");
  return text.endsWith(",0") ? text.slice(0, -2) : text;
}

function DeltaBadge({ kopecks, percent }: { kopecks: number | null; percent: number | null }) {
  if (kopecks === null) return null;
  const direction = kopecks < 0 ? "cheaper" : kopecks > 0 ? "pricier" : "same";
  const sign = kopecks < 0 ? "−" : kopecks > 0 ? "+" : "";
  const amount = formatKopecks(Math.abs(kopecks), { alwaysShowKopecks: true });
  const percentText = percent === null ? "" : ` (${sign}${formatPercentNumber(percent)}%)`;
  const description = direction === "cheaper"
    ? "дешевле средней"
    : direction === "pricier" ? "дороже средней" : "на уровне средней";
  return (
    <span
      className="fuel-station-delta tnum"
      data-direction={direction}
      aria-label={`${sign}${amount} за литр${percentText}, ${description}`}
    >
      <span aria-hidden="true">{sign}{amount}/л{percentText}</span>
    </span>
  );
}

function GroupRow({ item }: { item: FuelGroupAggregate }) {
  return (
    <li className="fuel-station-row">
      <div className="fuel-station-head">
        <strong className="fuel-station-name">{item.label}</strong>
        <DeltaBadge kopecks={item.priceDeltaKopecks} percent={item.priceDeltaPercent} />
      </div>
      <p className="fuel-station-meta">
        <span className="tnum">{formatFillCount(item.fillCount)}</span>
        <span className="fuel-station-sep" aria-hidden="true">·</span>
        <span className="tnum">{formatLiters(item.totalLiters)}</span>
        <span className="fuel-station-sep" aria-hidden="true">·</span>
        {item.avgPricePerLiterKopecks !== null ? (
          <span className="fuel-station-price tnum">
            {formatKopecks(item.avgPricePerLiterKopecks, { alwaysShowKopecks: true })}/л
          </span>
        ) : (
          <span className="fuel-station-price">Цена за литр не указана</span>
        )}
      </p>
      {item.avgConsumptionLPer100Km !== null ? (
        <p className="fuel-station-consumption tnum">
          Средний расход {formatConsumption(item.avgConsumptionLPer100Km)}
        </p>
      ) : null}
    </li>
  );
}

function sampleCoverageLabel(expenses?: Expense[]): string | null {
  if (!expenses || expenses.length === 0) return null;
  if (expenses.length >= 100) return "по последним 100 записям";
  const dates = expenses
    .map((expense) => expense.date)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (!first || !last) return null;
  const year = Number(last.slice(0, 4));
  return first === last
    ? `за ${formatDateRu(first, year)}`
    : `за ${formatDateRu(first, year)} — ${formatDateRu(last, year)}`;
}

export function FuelStationsPanel({ expenses }: { expenses?: Expense[] }) {
  const headingId = useId();
  const analytics = useMemo(() => analyzeFuelStations(expenses), [expenses]);
  const coverage = useMemo(() => sampleCoverageLabel(expenses), [expenses]);
  const [mode, setMode] = useState<BreakdownMode>("brand");

  if (analytics.fuelExpenseCount === 0) return null;

  const hasBrands = analytics.byBrand.length > 0;
  const hasGrades = analytics.byGrade.length > 0;

  if (!hasBrands && !hasGrades) {
    return (
      <section className="fuel-stations fuel-stations-empty" aria-labelledby={headingId}>
        <h4 id={headingId} className="fuel-stations-title">Аналитика АЗС и топлива</h4>
        <p className="fuel-stations-hint">
          Укажите АЗС или марку топлива в комментарии, подкатегории или позициях чека — например,
          «Лукойл АИ-95». Тогда здесь появится сравнение цен и расхода.
        </p>
      </section>
    );
  }

  const activeMode: BreakdownMode = mode === "brand"
    ? (hasBrands ? "brand" : "grade")
    : (hasGrades ? "grade" : "brand");
  const rows = activeMode === "brand" ? analytics.byBrand : analytics.byGrade;

  return (
    <section className="fuel-stations" aria-labelledby={headingId}>
      <div className="fuel-stations-head">
        <div className="fuel-stations-heading">
          <h4 id={headingId} className="fuel-stations-title">Аналитика АЗС и топлива</h4>
          <p className="fuel-stations-caption tnum">
            {analytics.overallAvgPricePerLiterKopecks !== null
              ? `Средняя цена: ${formatKopecks(analytics.overallAvgPricePerLiterKopecks, { alwaysShowKopecks: true })}/л`
              : "Добавьте объём заправок, чтобы сравнить цену за литр"}
          </p>
          {coverage ? (
            <p className="fuel-stations-coverage tnum">Данные: {coverage}</p>
          ) : null}
        </div>
        <div className="fuel-stations-switch" role="group" aria-label="Разрез аналитики топлива">
          <button
            type="button"
            aria-pressed={activeMode === "brand"}
            disabled={!hasBrands}
            onClick={() => setMode("brand")}
          >
            По АЗС
          </button>
          <button
            type="button"
            aria-pressed={activeMode === "grade"}
            disabled={!hasGrades}
            onClick={() => setMode("grade")}
          >
            По топливу
          </button>
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="fuel-stations-list">
          {rows.map((item) => <GroupRow key={item.id} item={item} />)}
        </ul>
      ) : (
        <p className="fuel-stations-hint">Для этого разреза пока нет распознанных заправок.</p>
      )}
    </section>
  );
}
