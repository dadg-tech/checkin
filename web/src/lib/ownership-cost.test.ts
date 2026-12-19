import assert from "node:assert/strict";
import test from "node:test";
import type { MarketWatch, OwnershipCost } from "@shared/types";
import { marketCost, ownershipRates } from "./ownership-cost.ts";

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
