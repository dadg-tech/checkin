import assert from "node:assert/strict";
import test from "node:test";
import type { FuelStats, OwnershipCost } from "@shared/types";
import { simulateTco } from "./tco-simulator.ts";

const cost: OwnershipCost = {
  from: "2025-01-01",
  through: "2025-12-31",
  days: 365,
  distanceKm: 10_000,
  fuelWashKopecks: 600_000,
  parkingKopecks: 30_000,
  otherKopecks: 20_000,
  serviceKopecks: 300_000,
  tiresKopecks: 100_000,
  insuranceKopecks: 50_000,
  tireSets: 1,
  tireMileageMissing: false,
};

test("simulator separates fixed annual costs from variable per-km costs", () => {
  const result = simulateTco({
    cost,
    annualKm: 20_000,
    fuelPriceDeltaPercent: 0,
    horizonYears: 2,
  });
  assert.equal(result.usesFuelStats, false);
  assert.equal(result.fuelPerKmKopecks, 60);
  assert.equal(result.maintenancePerKmKopecks, 40);
  assert.equal(result.variablePerKmKopecks, 100);
  assert.equal(result.amortizedBaseKopecks, 50_000);
  assert.equal(result.insuranceAnnualKopecks, 50_000);
  assert.equal(result.annualTaxKopecks, 0);
  assert.equal(result.fixedAnnualKopecks, 100_000);
  assert.equal(result.annualTotalKopecks, 2_100_000);
  assert.equal(result.monthlyKopecks, 175_000);
  assert.equal(result.horizonTotalKopecks, 4_200_000);
  assert.equal(result.projectedPerKmKopecks, 105);
  assert.equal(result.baselineAnnualKopecks, 1_100_000);
  assert.equal(result.baselineMonthlyKopecks, 91_667);
  assert.equal(result.baselineHorizonKopecks, 2_200_000);
  assert.equal(result.baselinePerKmKopecks, 110);
  assert.equal(result.deltaMonthlyKopecks, 83_333);
  assert.equal(result.deltaHorizonKopecks, 2_000_000);
  assert.equal(result.deltaPerKmKopecks, -5);
});

test("fuel price delta and annual tax feed the projection", () => {
  const result = simulateTco({
    cost,
    annualTaxKopecks: 500_000,
    annualKm: 20_000,
    fuelPriceDeltaPercent: 10,
    horizonYears: 1,
  });
  assert.equal(result.fuelPerKmKopecks, 66);
  assert.equal(result.variablePerKmKopecks, 106);
  assert.equal(result.fixedAnnualKopecks, 600_000);
  assert.equal(result.annualTotalKopecks, 2_720_000);
  assert.equal(result.monthlyKopecks, 226_667);
  assert.equal(result.horizonTotalKopecks, 2_720_000);
  assert.equal(result.deltaHorizonKopecks, 1_620_000);
});

test("fuel stats replace the per-km fuel estimate and keep washes in the base", () => {
  const fuelStats: FuelStats = {
    avgLitersPer100Km: 10,
    lastPricePerLiterKopecks: 5_000,
  };
  const result = simulateTco({
    cost: { ...cost, fuelWashKopecks: 5_500_000 },
    fuelStats,
    annualKm: 10_000,
    fuelPriceDeltaPercent: -15,
    horizonYears: 3,
  });
  assert.equal(result.usesFuelStats, true);
  assert.equal(result.fuelPerKmKopecks, 425);
  assert.equal(result.maintenancePerKmKopecks, 40);
  assert.equal(result.variablePerKmKopecks, 465);
  // parking+other (50k) + wash remainder (500k) = 550k base; + 50k insurance.
  assert.equal(result.amortizedBaseKopecks, 550_000);
  assert.equal(result.fixedAnnualKopecks, 600_000);
  assert.equal(result.annualTotalKopecks, 5_250_000);
  assert.equal(result.monthlyKopecks, 437_500);
  assert.equal(result.horizonTotalKopecks, 15_750_000);
  assert.equal(result.projectedPerKmKopecks, 525);
});

test("missing distance pushes unmeasurable costs into the fixed base", () => {
  const result = simulateTco({
    cost: { ...cost, distanceKm: null },
    annualKm: 15_000,
    fuelPriceDeltaPercent: 0,
    horizonYears: 1,
  });
  assert.equal(result.variablePerKmKopecks, 0);
  assert.equal(result.amortizedBaseKopecks, 1_050_000);
  assert.equal(result.fixedAnnualKopecks, 1_100_000);
  assert.equal(result.annualTotalKopecks, 1_100_000);
  assert.equal(result.monthlyKopecks, 91_667);
  assert.equal(result.projectedPerKmKopecks, 73);
  assert.equal(result.baselinePerKmKopecks, null);
  assert.equal(result.deltaPerKmKopecks, null);
  assert.equal(result.deltaMonthlyKopecks, 0);
});

test("baseline keeps signed refund balances and floors only the annual total", () => {
  const withRefund = simulateTco({
    cost: { ...cost, otherKopecks: -200_000 },
    annualKm: 10_000,
    fuelPriceDeltaPercent: 0,
    horizonYears: 1,
  });
  // 600k fuel+wash + 30k parking + 300k service + 100k tires + 50k insurance - 200k refund.
  assert.equal(withRefund.baselineAnnualKopecks, 880_000);
  assert.equal(withRefund.baselineMonthlyKopecks, 73_333);
  assert.equal(withRefund.baselineHorizonKopecks, 880_000);

  const netRefund = simulateTco({
    cost: {
      ...cost,
      fuelWashKopecks: -2_000_000,
      parkingKopecks: 0,
      otherKopecks: 0,
      serviceKopecks: 0,
      tiresKopecks: 0,
      insuranceKopecks: 0,
    },
    annualKm: 10_000,
    fuelPriceDeltaPercent: 0,
    horizonYears: 1,
  });
  assert.equal(netRefund.baselineAnnualKopecks, 0);
  assert.equal(netRefund.baselineMonthlyKopecks, 0);
  assert.equal(netRefund.baselineHorizonKopecks, 0);
});

test("slider inputs clamp to their supported ranges", () => {
  const low = simulateTco({
    cost,
    annualKm: 1,
    fuelPriceDeltaPercent: -99,
    horizonYears: 1,
  });
  assert.equal(low.annualKm, 5_000);
  assert.equal(low.fuelPriceDeltaPercent, -15);
  assert.equal(low.fuelPerKmKopecks, 51);

  const high = simulateTco({
    cost,
    annualKm: 999_999,
    fuelPriceDeltaPercent: 99,
    horizonYears: 3,
  });
  assert.equal(high.annualKm, 40_000);
  assert.equal(high.fuelPriceDeltaPercent, 40);
  assert.equal(high.fuelPerKmKopecks, 84);
  assert.equal(high.horizonYears, 3);
});
