import { consumptionValue, volumeFactor } from "../lib/regional.ts";
import { t } from "../lib/i18n.ts";
import { useId, useRef, type ReactNode } from "react";
import type { Expense, FuelCompletion, FuelHistoryResponse } from "@shared/types";
import { CategoryIcon } from "./Icons.tsx";
import { FuelStationsPanel } from "./FuelStationsPanel.tsx";
import { formatDateRangeRu, formatDateRu, formatFullDateRu, formatMonthRu } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { fuelAlerts } from "../lib/fuel-alerts.ts";
import { formatConsumption, formatEconomy, volumeUnit, formatKopecks, formatWrappableKopecks } from "../lib/money.ts";
import { useFuelHistoryQuery } from "../lib/queries.ts";

interface Point {
  expenseId: number;
  date: string;
  startDate?: string;
  value: number | null;
}

const missingDetails = {
  liters: t("FuelTrend.missingFuelVolume"),
  odometer: t("FuelTrend.missingOdometerReading"),
  both: t("FuelTrend.missingFuelVolumeAndOdometerReading"),
} satisfies Record<FuelCompletion["missing"], string>;

const guidance = {
  nextFull: t("FuelTrend.atYourNextFullTankEnterTheVolume"),
  missed: t("FuelTrend.thereIsAGapAfterItRecordTwo"),
  odometer: t("FuelTrend.checkTheOdometerReadingsTheSecondFullTank"),
  multiple: t("FuelTrend.completeSeveralFuelEntriesInThisIntervalTo"),
} satisfies Record<NonNullable<FuelHistoryResponse["guidance"]>, string>;

function FuelSeries({ title, points, format, empty, year, children }: {
  title: string;
  points: Point[];
  format: (value: number) => string;
  empty: string;
  year: number;
  children?: ReactNode;
}) {
  const headingId = useId();
  const readings = points.filter((point): point is Point & { value: number } => point.value !== null);
  const latest = readings.at(-1);
  if (!latest) {
    return (
      <section aria-labelledby={headingId}>
        <h4 id={headingId}>{title}</h4>
        {empty && <p className="expenses-status">{empty}</p>}
        {children}
      </section>
    );
  }

  const first = readings[0]!;
  const start = Date.parse(first.date);
  const span = Date.parse(latest.date) - start;
  let min = first.value;
  let max = first.value;
  for (const { value } of readings) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  let line = "";
  let marks = "";
  let continued = false;
  for (const { date, value } of points) {
    if (value === null) {
      continued = false;
      continue;
    }
    const x = span === 0 ? 500 : 8 + 984 * (Date.parse(date) - start) / span;
    const y = min === max ? 56 : 8 + 96 * (max - value) / (max - min);
    const xy = x.toFixed(2) + " " + y.toFixed(2);
    line += (continued ? "L" : "M") + xy;
    marks += "M" + xy + "h.01";
    continued = true;
  }

  return (
    <section aria-labelledby={headingId}>
      <h4 id={headingId}>{title}</h4>
      <p className="fuel-trend-reading tnum">
        <strong>{format(latest.value)}</strong>
        {latest.startDate
          ? <span className="expenses-meta">{t("FuelTrend.calculatedFor")} {formatDateRangeRu(latest.startDate, latest.date, year)}</span>
          : <time className="expenses-meta" dateTime={latest.date}>{formatDateRu(latest.date, year)}</time>}
      </p>
      {readings.length > 1 ? (
        <div className="fuel-trend-plot">
          <div className="fuel-trend-axis expenses-meta tnum" aria-hidden="true">
            {max !== min ? <span>{format(max)}</span> : null}
            <span>{format(min)}</span>
          </div>
          <svg
            role="img"
            aria-label={title + t("FuelTrend.chart")}
            aria-description={`${t("FuelTrend.minimum")} ${format(min)}, ${t("FuelTrend.maximum")} ${format(max)}. ${t("FuelTrend.allReadingsAreListedBelowTheChart")}`}
            viewBox="0 0 1000 112"
            preserveAspectRatio="none"
          >
            <path className="fuel-trend-grid" d={min === max ? "M0 56H1000" : "M0 8H1000M0 56H1000M0 104H1000"} vectorEffect="non-scaling-stroke" />
            <path className="fuel-trend-line" d={line} vectorEffect="non-scaling-stroke" />
            <path className="fuel-trend-points" d={marks} vectorEffect="non-scaling-stroke" />
          </svg>
          {span > 0 ? (
            <div className="fuel-trend-dates expenses-meta">
              <time dateTime={first.date}>{formatDateRu(first.date, year)}</time>
              <time dateTime={latest.date}>{formatDateRu(latest.date, year)}</time>
            </div>
          ) : null}
        </div>
      ) : null}
      {readings.length > 1 ? (
        <details className="fuel-trend-details">
          <summary>{t("FuelTrend.valuesForThisPeriod")}</summary>
          <ul className="expenses-list tnum">
            {readings.toReversed().map(({ expenseId, date, value }) => (
              <li key={expenseId}>
                <time dateTime={date}>{formatDateRu(date, year)}</time>
                <strong>{format(value)}</strong>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {children}
    </section>
  );
}

export function FuelTrend({ month, isOffline, onComplete, expenses }: {
  month: string;
  isOffline: boolean;
  onComplete: (expense: FuelCompletion, heading: HTMLElement) => void;
  expenses?: Expense[];
}) {
  const history = useFuelHistoryQuery(month);
  const heading = useRef<HTMLHeadingElement>(null);
  const { canChangeRecord } = useGarageAccess();
  const year = Number(month.slice(0, 4));
  const alerts = fuelAlerts(history.data?.consumption ?? []);
  const completion = history.data?.completion;
  const advice = history.data?.guidance && guidance[history.data.guidance];
  return (
    <section className="expenses-panel" aria-labelledby="fuel-trend-heading">
      <div className="fuel-trend-header">
        <h3 ref={heading} tabIndex={-1} id="fuel-trend-heading" className="section-title"><CategoryIcon category="fuel" size={20} />{t("FuelTrend.fuelTrends")}</h3>
        <p className="expenses-meta">{t("FuelTrend.12MonthsIncluding")} {formatMonthRu(month).toLowerCase()}</p>
      </div>
      {history.data && !history.isError ? (
        <div className="fuel-trend-series">
          <FuelSeries
            title={t("FuelTrend.fuelEconomy")}
            points={history.data.consumption.map(({ litersPer100Km, ...fill }) => ({ ...fill, value: litersPer100Km === null ? null : consumptionValue(litersPer100Km) }))}
            format={formatEconomy}
            empty={advice ? "" : t("FuelTrend.recordTheOdometerAtTwoFullTanksAnd")}
            year={year}
          >
            {alerts.length > 0 && (
              <details className="fuel-trend-details">
                <summary>{t("FuelTrend.unusualFuelConsumption")} · {alerts.length}</summary>
                <p className="expenses-meta">{t("FuelTrend.fuelUsedPerDistanceChangedByMoreThan")}</p>
                <ul className="expenses-list tnum">
                  {alerts.toReversed().map(({ interval, reference, changePercent, sampleSize }) => (
                    <li key={interval.expenseId}>
                      <strong>{formatDateRangeRu(interval.startDate ?? interval.date, interval.date, year)} · {changePercent > 0 ? "+" : "−"}{Math.abs(changePercent)}%</strong>
                      <span>{formatConsumption(interval.litersPer100Km)} · {t("FuelTrend.typical")} {formatConsumption(reference)} ({t("FuelTrend.intervals")} · {sampleSize})</span>
                    </li>
                  ))}
                </ul>
                <p className="expenses-meta">{t("FuelTrend.checkFuelVolumesMileageAndMissingFillsCold")}</p>
              </details>
            )}
            {advice && <p className="expenses-status">{advice}</p>}
            {completion && canChangeRecord(completion.createdBy) && (
              <div className="fuel-completion">
                <strong className="tnum">
                  <span>{t("FuelTrend.fillUp")} <time dateTime={completion.date}>{formatFullDateRu(completion.date, year)}</time></span>
                  <span>{formatWrappableKopecks(completion.amountKopecks)}</span>
                </strong>
                <span>{missingDetails[completion.missing]}</span>
                <button type="button" className="expenses-control" aria-haspopup="dialog" disabled={isOffline || history.isFetching}
                  onClick={() => heading.current && onComplete(completion, heading.current)}>
                  {isOffline ? t("FuelTrend.connectToEdit") : history.isFetching ? t("FuelTrend.updating") : t("FuelTrend.completeFillUp")}
                </button>
              </div>
            )}
          </FuelSeries>
          <FuelSeries
            title={volumeFactor === 1 ? t("FuelTrend.pricePerLiter") : t("FuelTrend.pricePerGallon")}
            points={history.data.prices.map(({ pricePerLiterKopecks, ...fill }) => ({ ...fill, value: pricePerLiterKopecks }))}
            format={(value) => formatKopecks(Math.round(value * volumeFactor), { alwaysShowKopecks: true }) + "/" + volumeUnit()}
            empty={t("FuelTrend.enterTheVolumeForAtLeastOneFill")}
            year={year}
          />
        </div>
      ) : history.isError || isOffline ? (
        <div role="status" className="expenses-status">
          <p>{isOffline ? t("FuelTrend.fuelTrendsUnavailableOffline") : t("FuelTrend.couldNotLoadFuelTrends")}</p>
          <button type="button" className="expenses-control" disabled={isOffline || history.isFetching}
            onClick={() => void history.refetch()}>{t("FuelTrend.retry")}</button>
        </div>
      ) : (
        <p role="status" className="expenses-status">{t("FuelTrend.loadingFuelTrends")}</p>
      )}
      <FuelStationsPanel expenses={expenses} />
    </section>
  );
}
