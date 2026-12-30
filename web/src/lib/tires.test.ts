import assert from "node:assert/strict";
import test from "node:test";
import type { TireChangeover, TireSet } from "@shared/types";
import { matchesTirePurchase, tireSetUsage } from "./tires.ts";

test("only a separate same-day purchase can track tire wear, never its refund", () => {
  const date = "2026-04-12";
  const purchase = { id: 1, date, category: "tires" } as const;
  const refund = { ...purchase, id: 2, refundOfExpenseId: purchase.id };
  assert.deepEqual([purchase, refund].filter(item => matchesTirePurchase(item, date, 3)), [purchase]);
  assert.equal(matchesTirePurchase({ ...purchase, isRefund: true }, date, 3), false);
  assert.equal(matchesTirePurchase(purchase, date, 3, 1), false);
  assert.equal(matchesTirePurchase(purchase, "2026-04-13", 3), false);
  assert.equal(matchesTirePurchase({ ...purchase, category: "service" }, date, 3), true);
  assert.equal(matchesTirePurchase({ ...purchase, category: "other" }, date, 3), true);
});

const summer: TireSet = { season: "summer", purchaseDate: null, model: "", size: "", storageLocation: "" };
const winter: TireSet = { ...summer, season: "winter" };
const changeovers: TireChangeover[] = [
  { id: 3, date: "2025-04-12", season: "summer", odometerKm: 42_000 },
  { id: 2, date: "2024-11-08", season: "winter", odometerKm: 38_000 },
  { id: 1, date: "2024-04-17", season: "summer", odometerKm: 30_000 },
];

function car(odometerUpdatedAt: string | null, odometerKm: number) {
  return { odometerKm, odometerUpdatedAt };
}

test("counts closed periods for each season and the open one up to the latest reading", () => {
  const reading = car("2025-05-01", 43_200);
  assert.deepEqual(tireSetUsage(summer, changeovers, reading), { active: true, mileageKm: 9_200 });
  assert.deepEqual(tireSetUsage(winter, changeovers, reading), { active: false, mileageKm: 4_000 });
});

test("ignores earlier or lower odometer readings and distinguishes a new installation from no history", () => {
  assert.equal(tireSetUsage(summer, changeovers, car("2025-04-11", 44_000)).mileageKm, 8_000);
  assert.equal(tireSetUsage(summer, changeovers, car("2025-04-13", 41_000)).mileageKm, 8_000);
  assert.deepEqual(tireSetUsage(summer, changeovers.slice(0, 1), car(null, 0)), { active: true, mileageKm: 0 });
  assert.deepEqual(tireSetUsage(winter, changeovers.slice(0, 1), car(null, 0)), { active: false, mileageKm: null });
});

test("does not transfer previous seasonal mileage or installed status to a replacement purchase", () => {
  const reading = car("2025-05-01", 43_200);
  assert.deepEqual(tireSetUsage({ ...summer, purchaseDate: "2025-04-12" }, changeovers, reading), {
    active: true, mileageKm: 1_200,
  });
  assert.deepEqual(tireSetUsage({ ...summer, purchaseDate: "2025-04-13" }, changeovers, reading), {
    active: false, mileageKm: null,
  });
});
