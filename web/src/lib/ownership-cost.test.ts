import assert from "node:assert/strict";
import test from "node:test";
import type { MarketWatch, MonthlySummaryResponse, OdometerReading, OwnershipCost } from "@shared/types";
import { compareCostMonths, marketCost, ownershipRates } from "./ownership-cost.ts";

const cost: OwnershipCost = {
  from: "2024-02-01", through: "2024-02-29", days: 29, distanceKm: 200,
  fuelWashKopecks: 40_000, parkingKopecks: 0, serviceKopecks: 150_000, tiresKopecks: 50_000, insuranceKopecks: 65_000,
  otherKopecks: 5_100, tireSets: 1, tireMileageMissing: false,
};
const watch: MarketWatch = {
  model: { id: "kia/rio", make: "Kia", name: "Rio" }, year: 2018,
  sourceUrl: "", updatedAt: "", stale: false,
  months: [
    { month: "2023-12", priceKopecks: 131_000_000, listingCount: 30 },
    { month: "2024-01", priceKopecks: 130_000_000, listingCount: 35 },
    { month: "2024-02", priceKopecks: 129_000_000, listingCount: 60 },
  ],
};

test("TCO combines accrued layers once and rounds signed unit prices half up", () => {
  assert.deepEqual(ownershipRates(cost), { total: 310100, perKm: 1551, perDay: 10693, maintenance: 265000 });
  assert.equal(ownershipRates(cost, -620200).perKm, -1551);
  assert.equal(ownershipRates({ ...cost, distanceKm: null }).perKm, null);
});

test("TCO keeps parking and toll roads in the running layer", () => {
  const withParking = { ...cost, parkingKopecks: 2_300 };
  assert.deepEqual(ownershipRates(withParking), { total: 312400, perKm: 1562, perDay: 10772, maintenance: 265000 });
  assert.deepEqual(ownershipRates({ ...withParking, parkingKopecks: 0 }), ownershipRates(cost));
});

test("market value uses matching month endpoints or the observed daily trend for the open month", () => {
  assert.equal(marketCost(cost, watch)?.amount, 1_000_000);
  const march = { ...cost, from: "2024-03-01", through: "2024-03-10", days: 10 };
  assert.equal(marketCost(march, watch, "2024-03")?.amount, 333333);
  const rising = { ...watch, months: [watch.months[1]!, { ...watch.months[2]!, priceKopecks: 130_000_003 }] };
  assert.equal(marketCost(march, rising, "2024-03")?.amount, -1);
  assert.equal(marketCost(march, watch, "2024-04"), null);
  assert.equal(marketCost({ ...march, from: "2020-01-01", days: 1531 }, watch, "2024-03"), null);
  assert.equal(marketCost(cost, { ...watch, stale: true }), null);
  assert.equal(marketCost(cost, { ...watch, months: watch.months.slice(-1) }), null);
  assert.equal(marketCost(cost, null), null);
});

test("cost changes normalize different calendar lengths and leave unavailable distance blank", () => {
  const previous: MonthlySummaryResponse = {
    month: "2028-01", entryCount: 3, fuelCount: 1, serviceVisitCount: 0,
    totalKopecks: 6200, totalLiters: 10, distanceKm: 100, costPerKmKopecks: 62, costPerDayKopecks: 200,
    trackingStartedOn: "2027-12-10", availableMonths: ["2028-01", "2028-02"],
    byCategory: [{ category: "fuel", totalKopecks: 6200, count: 1, sharePercent: 100 }],
  };
  const current: MonthlySummaryResponse = {
    ...previous, month: "2028-02", totalKopecks: 5800, distanceKm: null, costPerKmKopecks: null,
    byCategory: [{ category: "fuel", totalKopecks: 5800, count: 1, sharePercent: 100 }],
  };
  const comparison = compareCostMonths(current, previous);
  assert.deepEqual(comparison?.categories.map(({ category, before, next, percent }) => ({ category, before, next, percent })), [{ category: "fuel", before: 200, next: 200, percent: 0 }]);
  assert.equal(comparison?.perKm, null);
  assert.equal(comparison?.fuelPerKm, null);
  assert.equal(compareCostMonths({
    ...current, byCategory: [...current.byCategory, { category: "service", totalKopecks: 12000, count: 1, sharePercent: 67 }],
  }, previous)?.oneOff, 12000);
  assert.equal(compareCostMonths(current, { ...previous, trackingStartedOn: "2028-01-15" }), null);
  assert.equal(compareCostMonths(current, { ...previous, entryCount: 0 }), null);
  const reading = (recordedDate: string, odometerKm: number): OdometerReading => ({
    recordedDate, odometerKm, id: odometerKm, source: "manual", expenseId: null, serviceLogId: null, createdAt: "",
  });
  const boundaries = [reading("2028-01-01", 1000), reading("2028-02-01", 1100), reading("2028-03-01", 1200)];
  const increased = { ...current, totalKopecks: 7130, distanceKm: 100 };
  assert.equal(compareCostMonths(increased, previous, boundaries)?.perKm, 15);
  assert.equal(compareCostMonths(increased, previous, boundaries)?.perKmReaches(15), true);
  assert.equal(compareCostMonths(increased, previous, boundaries)?.perKmReaches(15.01), false);
  assert.equal(compareCostMonths(increased, previous, boundaries.slice(1))?.perKm, null);
});
