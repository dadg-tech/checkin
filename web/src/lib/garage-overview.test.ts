import assert from "node:assert/strict";
import test from "node:test";
import type { GarageCarTcoBenchmark } from "@shared/types";
import {
  computeNominalSpan,
  computeSharedSparklineMax,
  computeSubsetRatioOfSums,
  sharedPortfolioCurrency,
  toggleComparisonCar,
} from "./garage-overview.ts";

function makeCar(overrides: Partial<GarageCarTcoBenchmark>): GarageCarTcoBenchmark {
  return {
    carId: 1,
    carName: "BMW",
    spec: "",
    accessRole: "owner",
    archivedAt: null,
    rightCensored: true,
    from: "2026-01-01",
    through: "2026-03-01",
    days: 60,
    distanceKm: 2000,
    fullDays: 60,
    fullDistanceKm: 2000,
    cohortIncomplete: false,
    ownershipYears: [2026],
    yearSpanLabel: "2026",
    priceBasis: "nominal",
    fixedInsuranceKopecks: 60_000,
    fixedMarketKopecks: null,
    fixedTotalKopecks: 60_000,
    fixedTotalWithMarketKopecks: 60_000,
    fixedPerMonthKopecks: 30_000,
    fixedPerMonthWithMarketKopecks: 30_000,
    variableFuelWashKopecks: 80_000,
    variableServiceKopecks: 20_000,
    variableTiresKopecks: 0,
    variableOtherKopecks: 0,
    variableTotalKopecks: 100_000,
    variablePerKmKopecks: 50,
    totalKopecks: 160_000,
    totalWithMarketKopecks: 160_000,
    totalPerMonthKopecks: 80_000,
    totalPerMonthWithMarketKopecks: 80_000,
    totalPerKmKopecks: 80,
    totalPerKmWithMarketKopecks: 80,
    marketAvailable: false,
    tireMileageMissing: false,
    sparkline: [
      { month: "2026-02", cashKopecks: 40_000 },
      { month: "2026-03", cashKopecks: 120_000 },
    ],
    ...overrides,
  };
}

test("garage-overview computes non-additive ratio-of-sums across subset", () => {
  const f30 = makeCar({
    carId: 1,
    carName: "BMW F30",
    archivedAt: "2024-06-01T00:00:00Z",
    rightCensored: false,
    days: 360,
    distanceKm: 10_000,
    ownershipYears: [2023, 2024],
    yearSpanLabel: "2023–2024",
    fixedTotalKopecks: 120_000,
    fixedTotalWithMarketKopecks: 180_000,
    fixedMarketKopecks: 60_000,
    marketAvailable: true,
    variableTotalKopecks: 200_000,
    totalKopecks: 320_000,
    totalWithMarketKopecks: 380_000,
    sparkline: [{ month: "2024-05", cashKopecks: 350_000 }],
  });
  const g30 = makeCar({ carId: 2, carName: "BMW G30" });

  const totals = computeSubsetRatioOfSums([f30, g30]);
  // Variable/km = (200_000 + 100_000) / (10_000 + 2_000) = 25 (not average of 20 and 50 = 35)
  assert.equal(totals.variablePerKmKopecks, 25);
  // Fixed/mo = (120_000 + 60_000) * 30 / (360 + 60) = 12_857
  assert.equal(totals.fixedPerMonthKopecks, 12_857);
  assert.equal(computeSharedSparklineMax([f30, g30]), 350_000);
  assert.deepEqual(computeNominalSpan([f30, g30]), {
    minYear: 2023,
    maxYear: 2026,
    nominalWarning: true,
  });
});

test("comparison selection never excludes the last selected car", () => {
  const carIds = [1, 2, 3];
  const oneExcluded = toggleComparisonCar(carIds, new Set(), 2);
  assert.deepEqual([...oneExcluded], [2]);
  const twoExcluded = toggleComparisonCar(carIds, oneExcluded, 3);
  assert.deepEqual([...twoExcluded].sort(), [2, 3]);
  const stillTwo = toggleComparisonCar(carIds, twoExcluded, 1);
  assert.deepEqual([...stillTwo].sort(), [2, 3]);
  const reIncluded = toggleComparisonCar(carIds, stillTwo, 2);
  assert.deepEqual([...reIncluded], [3]);
  const unknown = toggleComparisonCar(carIds, stillTwo, 99);
  assert.deepEqual([...unknown].sort(), [2, 3]);
});

test("garage-overview determines the shared currency for the selected cars", () => {
  const rub = { carId: 1 };
  const eur = { carId: 2 };
  const anotherEur = { carId: 3 };
  const currencyForCar = (carId: number) => carId === rub.carId ? "RUB" : "EUR";

  assert.equal(sharedPortfolioCurrency([rub, eur], currencyForCar), null);
  assert.equal(sharedPortfolioCurrency([eur, anotherEur], currencyForCar), "EUR");
  assert.equal(sharedPortfolioCurrency([rub], currencyForCar), "RUB");
});
