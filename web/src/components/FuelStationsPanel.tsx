import { volumeFactor } from "../lib/regional.ts";
import { language, locale, t } from "../lib/i18n.ts";
import { useId, useMemo, useState } from "react";
import type { Expense } from "@shared/types";
import { formatDateRu } from "../lib/date.ts";
import { analyzeFuelStations, type FuelGroupAggregate } from "../lib/fuel-stations.ts";
import { formatConsumption, volumeUnit, formatKopecks, formatLiters } from "../lib/money.ts";
import "./FuelStationsPanel.css";

type BreakdownMode = "brand" | "grade";

const pluralRules = new Intl.PluralRules(language);

function formatFillCount(count: number): string {
  const form = pluralRules.select(count);
  const noun = form === "one" ? t("FuelStationsPanel.fillUp") : form === "few" ? t("FuelStationsPanel.fillUps") : t("FuelStationsPanel.fillUps2");
  return `${count} ${noun}`;
}

function formatPercentNumber(value: number): string {
  return Math.abs(value).toLocaleString(locale, { maximumFractionDigits: 1 });
}

function DeltaBadge({ kopecks, percent }: { kopecks: number | null; percent: number | null }) {
  if (kopecks === null) return null;
  const direction = kopecks < 0 ? "cheaper" : kopecks > 0 ? "pricier" : "same";
  const sign = kopecks < 0 ? "−" : kopecks > 0 ? "+" : "";
  const amount = formatKopecks(Math.round(Math.abs(kopecks) * volumeFactor), { alwaysShowKopecks: true });
  const percentText = percent === null ? "" : ` (${sign}${formatPercentNumber(percent)}%)`;
  const description = direction === "cheaper"
    ? t("FuelStationsPanel.belowAverage")
    : direction === "pricier" ? t("FuelStationsPanel.aboveAverage") : t("FuelStationsPanel.atTheAverage");
  return (
    <span
      className="fuel-station-delta tnum"
      data-direction={direction}
      aria-label={`${sign}${amount}/${volumeUnit()}${percentText}, ${description}`}
    >
      <span aria-hidden="true">{sign}{amount}/{volumeUnit()}{percentText}</span>
    </span>
  );
}

function GroupRow({ item }: { item: FuelGroupAggregate }) {
  return (
    <li className="fuel-station-row grid gap-1 min-w-0">
      <div className="fuel-station-head flex flex-wrap items-center justify-between min-w-0">
        <strong className="fuel-station-name">{item.label}</strong>
        <DeltaBadge kopecks={item.priceDeltaKopecks} percent={item.priceDeltaPercent} />
      </div>
      <p className="fuel-station-meta flex flex-wrap items-baseline">
        <span className="tnum">{formatFillCount(item.fillCount)}</span>
        <span className="fuel-station-sep" aria-hidden="true">·</span>
        <span className="tnum">{formatLiters(item.totalLiters)}</span>
        <span className="fuel-station-sep" aria-hidden="true">·</span>
        {item.avgPricePerLiterKopecks !== null ? (
          <span className="fuel-station-price tnum">
            {formatKopecks(Math.round(item.avgPricePerLiterKopecks * volumeFactor), { alwaysShowKopecks: true })}/{volumeUnit()}
          </span>
        ) : (
          <span className="fuel-station-price">{volumeFactor === 1 ? t("FuelStationsPanel.pricePerLiterUnavailable") : t("FuelStationsPanel.pricePerGallonUnavailable")}</span>
        )}
      </p>
      {item.avgConsumptionLPer100Km !== null ? (
        <p className="fuel-station-consumption tnum">
          {t("FuelStationsPanel.averageFuelEconomy")} {formatConsumption(item.avgConsumptionLPer100Km)}
        </p>
      ) : null}
    </li>
  );
}

function sampleCoverageLabel(expenses?: Expense[]): string | null {
  if (!expenses || expenses.length === 0) return null;
  if (expenses.length >= 100) return t("FuelStationsPanel.basedOnTheLast100Entries");
  const dates = expenses
    .map((expense) => expense.date)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (!first || !last) return null;
  const year = Number(last.slice(0, 4));
  return first === last
    ? `${t("FuelStationsPanel.for")} ${formatDateRu(first, year)}`
    : `${t("FuelStationsPanel.for")} ${formatDateRu(first, year)} — ${formatDateRu(last, year)}`;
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
        <h4 id={headingId} className="fuel-stations-title">{t("FuelStationsPanel.stationAndFuelAnalysis")}</h4>
        <p className="fuel-stations-hint">
          {t("FuelStationsPanel.includeTheStationOrFuelGradeInThe")}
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
      <div className="fuel-stations-head flex flex-wrap items-center justify-between min-w-0">
        <div className="fuel-stations-heading grid min-w-0">
          <h4 id={headingId} className="fuel-stations-title">{t("FuelStationsPanel.stationAndFuelAnalysis")}</h4>
          <p className="fuel-stations-caption">{t("Expenses.stationsPeriod")}</p>
          <p className="fuel-stations-caption tnum">
            {analytics.overallAvgPricePerLiterKopecks !== null
              ? `${t("FuelStationsPanel.averagePrice")} ${formatKopecks(Math.round(analytics.overallAvgPricePerLiterKopecks * volumeFactor), { alwaysShowKopecks: true })}/${volumeUnit()}`
              : t("FuelStationsPanel.enterFuelVolumesToComparePrices")}
          </p>
          {coverage ? (
            <p className="fuel-stations-coverage tnum">{t("FuelStationsPanel.data")} {coverage}</p>
          ) : null}
        </div>
        <div className="fuel-stations-switch inline-flex min-w-0" role="group" aria-label={t("FuelStationsPanel.groupFuelDataBy")}>
          <button
            type="button"
            aria-pressed={activeMode === "brand"}
            disabled={!hasBrands}
            onClick={() => setMode("brand")}
          >
            {t("FuelStationsPanel.station")}
          </button>
          <button
            type="button"
            aria-pressed={activeMode === "grade"}
            disabled={!hasGrades}
            onClick={() => setMode("grade")}
          >
            {t("FuelStationsPanel.fuel")}
          </button>
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="fuel-stations-list grid gap-2">
          {rows.map((item) => <GroupRow key={item.id} item={item} />)}
        </ul>
      ) : (
        <p className="fuel-stations-hint">{t("FuelStationsPanel.noRecognizedFillUpsForThisGroupingYet")}</p>
      )}
    </section>
  );
}
