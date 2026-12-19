import type { FuelStats, OwnershipCost } from "@shared/types";

export const TCO_ANNUAL_KM_MIN = 5_000;
export const TCO_ANNUAL_KM_MAX = 40_000;
export const TCO_ANNUAL_KM_STEP = 1_000;
export const TCO_FUEL_DELTA_MIN = -15;
export const TCO_FUEL_DELTA_MAX = 40;
export const TCO_FUEL_DELTA_STEP = 5;
export const TCO_HORIZON_YEARS = [1, 2, 3] as const;

export type TcoHorizonYears = (typeof TCO_HORIZON_YEARS)[number];

export interface TcoSimulationInput {
  cost: OwnershipCost;
  fuelStats?: FuelStats | null;
  annualTaxKopecks?: number | null;
  annualKm: number;
  fuelPriceDeltaPercent: number;
  horizonYears: TcoHorizonYears;
}

export interface TcoSimulationResult {
  annualKm: number;
  fuelPriceDeltaPercent: number;
  horizonYears: TcoHorizonYears;
  /** insurance + annual tax + amortized base */
  fixedAnnualKopecks: number;
  amortizedBaseKopecks: number;
  insuranceAnnualKopecks: number;
  annualTaxKopecks: number;
  fuelPerKmKopecks: number;
  maintenancePerKmKopecks: number;
  variablePerKmKopecks: number;
  annualTotalKopecks: number;
  monthlyKopecks: number;
  horizonTotalKopecks: number;
  projectedPerKmKopecks: number;
  baselineAnnualKopecks: number;
  baselineMonthlyKopecks: number;
  baselineHorizonKopecks: number;
  baselinePerKmKopecks: number | null;
  deltaMonthlyKopecks: number;
  deltaHorizonKopecks: number;
  deltaPerKmKopecks: number | null;
  usesFuelStats: boolean;
}

function nonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function signed(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeHorizon(value: number): TcoHorizonYears {
  return value === 2 || value === 3 ? value : 1;
}

/**
 * Project ownership costs for a what-if scenario. Fixed annual costs are
 * insurance, the annual transport tax and the annualized base (parking/other,
 * plus washes or costs that cannot be measured per km). Variable cost per km
 * combines fuel adjusted by the fuel price delta with service and tires per
 * observed kilometre. Baseline is the annualized realized run-rate.
 */
export function simulateTco(input: TcoSimulationInput): TcoSimulationResult {
  const annualKm = Math.round(clamp(input.annualKm, TCO_ANNUAL_KM_MIN, TCO_ANNUAL_KM_MAX));
  const fuelPriceDeltaPercent = clamp(
    input.fuelPriceDeltaPercent,
    TCO_FUEL_DELTA_MIN,
    TCO_FUEL_DELTA_MAX,
  );
  const horizonYears = normalizeHorizon(input.horizonYears);
  const { cost } = input;
  const days = Number.isFinite(cost.days) && cost.days > 0 ? cost.days : 1;
  const annualize = (kopecks: number) => Math.round((kopecks * 365) / days);

  const fuelWash = nonNegative(cost.fuelWashKopecks);
  const parking = nonNegative(cost.parkingKopecks);
  const other = nonNegative(cost.otherKopecks);
  const service = nonNegative(cost.serviceKopecks);
  const tires = nonNegative(cost.tiresKopecks);
  const insurance = nonNegative(cost.insuranceKopecks);
  const observedDistanceKm = typeof cost.distanceKm === "number" &&
      Number.isFinite(cost.distanceKm) && cost.distanceKm > 0
    ? cost.distanceKm
    : null;

  const avgConsumption = input.fuelStats?.avgLitersPer100Km;
  const pricePerLiter = input.fuelStats?.lastPricePerLiterKopecks;
  const usesFuelStats = typeof avgConsumption === "number" && Number.isFinite(avgConsumption) &&
    avgConsumption > 0 && typeof pricePerLiter === "number" && Number.isFinite(pricePerLiter) &&
    pricePerLiter > 0;

  // Base fuel cost per km in kopecks before the price delta.
  let fuelBasePerKmKopecks: number;
  if (usesFuelStats) {
    fuelBasePerKmKopecks = (avgConsumption / 100) * pricePerLiter;
  } else if (observedDistanceKm) {
    // Without fuel stats the realized fuel+wash layer is our best per-km proxy.
    fuelBasePerKmKopecks = fuelWash / observedDistanceKm;
  } else {
    fuelBasePerKmKopecks = 0;
  }

  const fuelPerKmKopecks = Math.max(
    0,
    Math.round(fuelBasePerKmKopecks * (1 + fuelPriceDeltaPercent / 100)),
  );
  const maintenancePerKmKopecks = observedDistanceKm
    ? Math.max(0, Math.round((service + tires) / observedDistanceKm))
    : 0;
  const variablePerKmKopecks = fuelPerKmKopecks + maintenancePerKmKopecks;

  let amortizedBaseKopecks = annualize(parking + other);
  if (usesFuelStats) {
    if (observedDistanceKm) {
      // Keep the non-fuel remainder (washes) as part of the annual base.
      const modeledFuelKopecks = fuelBasePerKmKopecks * observedDistanceKm;
      amortizedBaseKopecks += annualize(Math.max(0, fuelWash - modeledFuelKopecks));
    }
  } else if (!observedDistanceKm) {
    // No measured distance and no fuel stats: keep running costs fixed.
    amortizedBaseKopecks += annualize(fuelWash);
  }
  if (!observedDistanceKm) {
    amortizedBaseKopecks += annualize(service + tires);
  }

  const insuranceAnnualKopecks = annualize(insurance);
  const annualTaxKopecks = Math.max(
    0,
    Math.round(nonNegative(input.annualTaxKopecks)),
  );
  const fixedAnnualKopecks = insuranceAnnualKopecks + annualTaxKopecks + amortizedBaseKopecks;

  const annualTotalKopecks = fixedAnnualKopecks + variablePerKmKopecks * annualKm;
  const monthlyKopecks = Math.round(annualTotalKopecks / 12);
  const horizonTotalKopecks = annualTotalKopecks * horizonYears;
  const projectedPerKmKopecks = annualKm > 0 ? Math.round(annualTotalKopecks / annualKm) : 0;

  // Keep refund balances signed in the realized baseline sum; only floor the
  // final annualized total so a net-refund period never renders negative TCO.
  const realizedTotalKopecks =
    signed(cost.fuelWashKopecks) +
    signed(cost.parkingKopecks) +
    signed(cost.otherKopecks) +
    signed(cost.serviceKopecks) +
    signed(cost.tiresKopecks) +
    signed(cost.insuranceKopecks);
  const baselineAnnualKopecks = Math.max(0, annualize(realizedTotalKopecks));
  const baselineMonthlyKopecks = Math.round(baselineAnnualKopecks / 12);
  const baselineHorizonKopecks = baselineAnnualKopecks * horizonYears;
  const baselinePerKmKopecks = observedDistanceKm
    ? Math.round(realizedTotalKopecks / observedDistanceKm)
    : null;

  return {
    annualKm,
    fuelPriceDeltaPercent,
    horizonYears,
    fixedAnnualKopecks,
    amortizedBaseKopecks,
    insuranceAnnualKopecks,
    annualTaxKopecks,
    fuelPerKmKopecks,
    maintenancePerKmKopecks,
    variablePerKmKopecks,
    annualTotalKopecks,
    monthlyKopecks,
    horizonTotalKopecks,
    projectedPerKmKopecks,
    baselineAnnualKopecks,
    baselineMonthlyKopecks,
    baselineHorizonKopecks,
    baselinePerKmKopecks,
    deltaMonthlyKopecks: monthlyKopecks - baselineMonthlyKopecks,
    deltaHorizonKopecks: horizonTotalKopecks - baselineHorizonKopecks,
    deltaPerKmKopecks: baselinePerKmKopecks == null
      ? null
      : projectedPerKmKopecks - baselinePerKmKopecks,
    usesFuelStats,
  };
}
