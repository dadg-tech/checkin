import { t } from "../lib/i18n.ts";
import { distanceFactor } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { useMemo, useState } from "react";
import type { FuelStats, OwnershipCost } from "@shared/types";
import { formatConsumption, formatOdometerKm, formatSignedPercent, formatWrappableKopecks as money } from "../lib/money.ts";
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
import { annualTotalWithPlan } from "../lib/ownership-comparison.ts";
import { OwnershipComparison } from "./OwnershipComparison.tsx";

export interface TcoSimulatorPanelProps {
  cost: OwnershipCost;
  fuelStats?: FuelStats;
  annualTaxKopecks?: number;
  plannedServiceKopecks?: number;
}

function suggestedAnnualKm(cost: OwnershipCost): number {
  if (cost.days > 0 && cost.distanceKm && cost.distanceKm > 0) {
    const annualized = (cost.distanceKm * 365) / cost.days;
    const snapped = Math.round(annualized / TCO_ANNUAL_KM_STEP) * TCO_ANNUAL_KM_STEP;
    return Math.min(TCO_ANNUAL_KM_MAX, Math.max(TCO_ANNUAL_KM_MIN, snapped));
  }
  return 15_000;
}

function signedMoney(kopecks: number): string {
  return kopecks > 0 ? `+${money(kopecks)}` : money(kopecks);
}

function horizonLabel(years: TcoHorizonYears): string {
  if (years === 1) return t("TcoSimulatorPanel.1Year");
  if (years === 2) return t("TcoSimulatorPanel.2Years");
  return t("TcoSimulatorPanel.3Years");
}

function horizonTotalLabel(years: TcoHorizonYears): string {
  if (years === 1) return t("TcoSimulatorPanel.over1Year");
  if (years === 2) return t("TcoSimulatorPanel.over2Years");
  return t("TcoSimulatorPanel.over3Years");
}

export function TcoSimulatorPanel({ cost, fuelStats, annualTaxKopecks, plannedServiceKopecks }: TcoSimulatorPanelProps) {
  const [annualKm, setAnnualKm] = useState(() => suggestedAnnualKm(cost));
  const [fuelDelta, setFuelDelta] = useState(0);
  const [horizonYears, setHorizonYears] = useState<TcoHorizonYears>(1);

  const input = useMemo(
    () => ({
      cost,
      fuelStats,
      annualTaxKopecks,
      annualKm,
      fuelPriceDeltaPercent: fuelDelta,
      horizonYears,
    }),
    [cost, fuelStats, annualTaxKopecks, annualKm, fuelDelta, horizonYears],
  );

  const result = useMemo(() => simulateTco(input), [input]);
  const plannedTotal = annualTotalWithPlan(input, plannedServiceKopecks);
  const deltaDirection = Math.sign(result.deltaMonthlyKopecks);
  const averageConsumption = fuelStats?.avgLitersPer100Km;

  return (
    <div className="tco-simulator-body grid gap-3 min-w-0">
      <div className="tco-simulator-controls grid grid-cols-1 gap-3 min-w-0">
        <label className="tco-simulator-control grid gap-1 min-w-0">
          <span className="tco-simulator-label flex flex-wrap items-baseline justify-between min-w-0">
            <span>{t("TcoSimulatorPanel.annualDistance")}</span>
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
        <label className="tco-simulator-control grid gap-1 min-w-0">
          <span className="tco-simulator-label flex flex-wrap items-baseline justify-between min-w-0">
            <span>{t("TcoSimulatorPanel.fuelPrice")}</span>
            <output>{formatSignedPercent(fuelDelta)}</output>
          </span>
          <input
            type="range"
            min={TCO_FUEL_DELTA_MIN}
            max={TCO_FUEL_DELTA_MAX}
            step={TCO_FUEL_DELTA_STEP}
            value={fuelDelta}
            aria-valuetext={`${formatSignedPercent(fuelDelta)} ${t("TcoSimulatorPanel.vsCurrentPrice")}`}
            onChange={event => setFuelDelta(Number(event.target.value))}
          />
        </label>
        <div className="tco-simulator-control grid gap-1 min-w-0" role="group" aria-label={t("TcoSimulatorPanel.forecastPeriod")}>
          <span className="tco-simulator-label flex flex-wrap items-baseline justify-between min-w-0"><span>{t("TcoSimulatorPanel.period")}</span></span>
          <div className="tco-simulator-segment inline-flex min-w-0">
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
          <dt>{t("TcoSimulatorPanel.perMonth")}</dt>
          <dd>{money(result.monthlyKopecks)}</dd>
        </div>
        <div>
          <dt>{horizonTotalLabel(horizonYears)}</dt>
          <dd>{money(result.horizonTotalKopecks)}</dd>
        </div>
        <div>
          <dt>{distanceFactor === 1 ? t("TcoSimulatorPanel.perKilometer") : t("TcoSimulatorPanel.perMile")}</dt>
          <dd>{money(Math.round(result.projectedPerKmKopecks * distanceFactor), { alwaysShowKopecks: true })}{distanceLabel(t("TcoSimulatorPanel.km"))}</dd>
        </div>
      </dl>

      <p className="tco-simulator-delta tnum" data-direction={deltaDirection}>
        <span>{t("TcoSimulatorPanel.comparedWithCurrentSpending")}</span>
        <strong>{signedMoney(result.deltaMonthlyKopecks)}{t("TcoSimulatorPanel.mo")}</strong>
      </p>
      <p className="expenses-meta tco-simulator-delta-detail tnum">
        {t("TcoSimulatorPanel.over")} {horizonLabel(horizonYears)}: {signedMoney(result.deltaHorizonKopecks)} {t("TcoSimulatorPanel.vsActual")}
      </p>

      <p className="expenses-meta tco-simulator-breakdown tnum">
        {t("TcoSimulatorPanel.fixedCosts")} {money(result.fixedAnnualKopecks)}{t("TcoSimulatorPanel.yearFuel")}{" "}
        {money(Math.round(result.fuelPerKmKopecks * distanceFactor), { alwaysShowKopecks: true })}{distanceLabel(t("TcoSimulatorPanel.km"))} {t("TcoSimulatorPanel.serviceAndTires")}{" "}
        {money(Math.round(result.maintenancePerKmKopecks * distanceFactor), { alwaysShowKopecks: true })}{distanceLabel(t("TcoSimulatorPanel.km"))}
        {averageConsumption != null && Number.isFinite(averageConsumption) && averageConsumption > 0 && (
          <> {t("TcoSimulatorPanel.fuelEconomy")} {formatConsumption(averageConsumption)}</>
        )}
        {result.annualTaxKopecks > 0 && <> {t("TcoSimulatorPanel.taxIncluded")}</>}
      </p>

      <OwnershipComparison projection={result} plannedTotal={plannedTotal} />

      <details className="expenses-meta tco-simulator-more">
        <summary>{t("TcoSimulatorPanel.howWeCalculateTheForecast")}</summary>
        <p>
          {t("TcoSimulatorPanel.annualFixedCostsIncludeInsuranceVehicleTaxParking")}
        </p>
      </details>
    </div>
  );
}
