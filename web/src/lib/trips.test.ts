import assert from "node:assert/strict";
import test from "node:test";
import { tripFormSchema, tripMayIncludeDate } from "./trips.ts";

test("legacy trip lookup includes server dates across the date line", () => {
  const trip = { startDate: "2026-01-01", endDate: "2026-01-02" };
  assert.equal(tripMayIncludeDate(trip, "2025-12-30"), true);
  assert.equal(tripMayIncludeDate(trip, "2026-01-04"), true);
  assert.equal(tripMayIncludeDate(trip, "2026-01-05"), false);
});

const form = tripFormSchema(81200);
const start = { name: "  До Суздаля ", odometerKm: "81 200", budget: "1 001,05" };

test("travel mode accepts the latest reading and an optional budget in kopecks", () => {
  assert.deepEqual(form.parse(start), { name: "До Суздаля", odometerKm: 81200, budgetKopecks: 100105 });
  assert.equal(form.parse({ ...start, budget: " " }).budgetKopecks, undefined);
  assert.equal(form.parse({ ...start, budget: "0.01" }).budgetKopecks, 1);
});

test("travel mode refuses invalid names, lower readings and imprecise amounts", () => {
  for (const change of [
    { name: " " }, { name: "Я".repeat(81) }, { odometerKm: "81199" }, { odometerKm: "81200.1" },
    { odometerKm: "10000000" }, { budget: "0" }, { budget: "-1" }, { budget: "1,002" },
  ]) assert.equal(form.safeParse({ ...start, ...change }).success, false);
});
