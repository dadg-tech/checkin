import { useId, useMemo, useState } from "react";
import type { FuelStats, OwnershipCost } from "@shared/types";
import { formatConsumption, formatOdometerKm, formatWrappableKopecks as money } from "../lib/money.ts";
import {
  simulateTco,
  TCO_ANNUAL_KM_MAX,
  TCO_ANNUAL_KM_MIN,
  TCO_ANNUAL_KM_STEP,
  TCO_FUEL_DELTA_MAX,
  TCO_FUEL_DELTA_MIN,
  TCO_FUEL_DELTA_STEP,
  TCO_HORIZON_YEARS,
  type TcoHorizonYears,
} from "../lib/tco-simulator.ts";
import "./TcoSimulatorPanel.css";

export interface TcoSimulatorPanelProps {
  cost: OwnershipCost;
  fuelStats?: FuelStats;
  annualTaxKopecks?: number;
}

function suggestedAnnualKm(cost: OwnershipCost): number {
  if (cost.days > 0 && cost.distanceKm && cost.distanceKm > 0) {
    const annualized = (cost.distanceKm * 365) / cost.days;
    const snapped = Math.round(annualized / TCO_ANNUAL_KM_STEP) * TCO_ANNUAL_KM_STEP;
    return Math.min(TCO_ANNUAL_KM_MAX, Math.max(TCO_ANNUAL_KM_MIN, snapped));
  }
  return 15_000;
}

function formatSignedPercent(value: number): string {
  if (value > 0) return `+${value}%`;
  if (value < 0) return `−${Math.abs(value)}%`;
  return "0%";
}

function signedMoney(kopecks: number): string {
  return kopecks > 0 ? `+${money(kopecks)}` : money(kopecks);
}

function horizonLabel(years: TcoHorizonYears): string {
  if (years === 1) return "1 год";
  if (years === 2) return "2 года";
  return "3 года";
}

function horizonTotalLabel(years: TcoHorizonYears): string {
  if (years === 1) return "За 1 год";
  if (years === 2) return "За 2 года";
  return "За 3 года";
}

export function TcoSimulatorPanel({ cost, fuelStats, annualTaxKopecks }: TcoSimulatorPanelProps) {
  const headingId = useId();
  const [annualKm, setAnnualKm] = useState(() => suggestedAnnualKm(cost));
  const [fuelDelta, setFuelDelta] = useState(0);
  const [horizonYears, setHorizonYears] = useState<TcoHorizonYears>(1);

  const result = useMemo(
    () => simulateTco({
      cost,
      fuelStats,
      annualTaxKopecks,
      annualKm,
      fuelPriceDeltaPercent: fuelDelta,
      horizonYears,
    }),
    [cost, fuelStats, annualTaxKopecks, annualKm, fuelDelta, horizonYears],
  );

  const deltaDirection = Math.sign(result.deltaMonthlyKopecks);
  const averageConsumption = fuelStats?.avgLitersPer100Km;

  return (
    <section className="cost-surface cost-surface-simulator" aria-labelledby={headingId}>
      <details className="tco-simulator-details">
        <summary className="tco-simulator-summary">
          <span className="tco-simulator-summary-text">
            <span className="cost-surface-kicker">What-If · сценарий владения</span>
            <span id={headingId} className="cost-surface-title">Симулятор стоимости владения</span>
            <span className="expenses-meta">
              Пробег, цена топлива и срок — прогноз не меняет факт TCO.
            </span>
          </span>
          <span className="tco-simulator-chevron" aria-hidden="true">›</span>
        </summary>
        <div className="tco-simulator-body">
          <div className="tco-simulator-controls">
            <label className="tco-simulator-control">
              <span className="tco-simulator-label">
                <span>Годовой пробег</span>
                <output>{formatOdometerKm(annualKm)}</output>
              </span>
              <input
                type="range"
                min={TCO_ANNUAL_KM_MIN}
                max={TCO_ANNUAL_KM_MAX}
                step={TCO_ANNUAL_KM_STEP}
                value={annualKm}
                aria-valuetext={formatOdometerKm(annualKm)}
                onChange={event => setAnnualKm(Number(event.target.value))}
              />
            </label>
            <label className="tco-simulator-control">
              <span className="tco-simulator-label">
                <span>Цена топлива</span>
                <output>{formatSignedPercent(fuelDelta)}</output>
              </span>
              <input
                type="range"
                min={TCO_FUEL_DELTA_MIN}
                max={TCO_FUEL_DELTA_MAX}
                step={TCO_FUEL_DELTA_STEP}
                value={fuelDelta}
                aria-valuetext={`${formatSignedPercent(fuelDelta)} к текущей цене`}
                onChange={event => setFuelDelta(Number(event.target.value))}
              />
            </label>
            <div className="tco-simulator-control" role="group" aria-label="Горизонт прогноза">
              <span className="tco-simulator-label"><span>Горизонт</span></span>
              <div className="tco-simulator-segment">
                {TCO_HORIZON_YEARS.map(year => (
                  <button
                    key={year}
                    type="button"
                    aria-pressed={horizonYears === year}
                    onClick={() => setHorizonYears(year)}
                  >
                    {horizonLabel(year)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <dl className="tco-simulator-metrics tnum" aria-live="polite">
            <div>
              <dt>В месяц</dt>
              <dd>{money(result.monthlyKopecks)}</dd>
            </div>
            <div>
              <dt>{horizonTotalLabel(horizonYears)}</dt>
              <dd>{money(result.horizonTotalKopecks)}</dd>
            </div>
            <div>
              <dt>За километр</dt>
              <dd>{money(result.projectedPerKmKopecks, { alwaysShowKopecks: true })}/км</dd>
            </div>
          </dl>

          <p className="tco-simulator-delta tnum" data-direction={deltaDirection}>
            <span>К текущему темпу расходов</span>
            <strong>{signedMoney(result.deltaMonthlyKopecks)}/мес</strong>
          </p>
          <p className="expenses-meta tco-simulator-delta-detail tnum">
            За {horizonLabel(horizonYears)}: {signedMoney(result.deltaHorizonKopecks)} к факту
          </p>

          <p className="expenses-meta tco-simulator-breakdown tnum">
            Постоянные {money(result.fixedAnnualKopecks)}/год · топливо{" "}
            {money(result.fuelPerKmKopecks, { alwaysShowKopecks: true })}/км · ТО и шины{" "}
            {money(result.maintenancePerKmKopecks, { alwaysShowKopecks: true })}/км
            {averageConsumption != null && Number.isFinite(averageConsumption) && averageConsumption > 0 && (
              <> · расход {formatConsumption(averageConsumption)}</>
            )}
            {result.annualTaxKopecks > 0 && <> · налог включён</>}
          </p>

          <details className="expenses-meta tco-simulator-more">
            <summary>Как считаем прогноз</summary>
            <p>
              Постоянные расходы за год — страховка, транспортный налог и базовая часть
              (парковки, прочие расходы и мойки). Переменные расходы считаем за километр:
              топливо с учётом выбранного изменения цены и ТО с шинами по фактическому пробегу.
              База сравнения — текущий фактический темп расходов за период.
            </p>
          </details>
        </div>
      </details>
    </section>
  );
}
