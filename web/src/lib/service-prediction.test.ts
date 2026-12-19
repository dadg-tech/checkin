import assert from "node:assert/strict";
import test from "node:test";
import type { OdometerReading } from "@shared/types";
import { servicePredictions } from "./service-prediction.ts";

const today = "2026-05-01";
const task = {
  id: 7, status: "ok" as const, kind: "service" as const, intervalKm: 8000, intervalMonths: null,
  dueDate: null, dueOdometerKm: 18000, lastDoneDate: "2026-04-01", lastDoneOdometerKm: 10000,
};
function log(doneDate: string, odometerKm: number | null) {
  return { maintenanceItemId: 7, doneDate, odometerKm };
}
function reading(recordedDate: string, odometerKm: number): OdometerReading {
  return { id: 1, source: "manual", recordedDate, odometerKm, expenseId: null, serviceLogId: null, createdAt: recordedDate };
}
const records = [log("2026-04-01", 10000), log("2025-12-01", 4000), log("2026-02-01", 7000)];
const readings = [reading(today, 12000), reading("2026-04-11", 10000)];

test("uses linked services, daily maxima and the earlier of time, mileage and plan", () => {
  const { rows, rate } = servicePredictions([task, { ...task, kind: "document" }], [
    ...records, log("2026-02-01", 6800), { ...log("2026-04-10", 11500), maintenanceItemId: 90 },
    log("2026-07-20", 24000),
  ], [...readings, reading(today, 11800)], today);
  assert.deepEqual(rate, { days: 20, km: 2000, currentKm: 12000, latest: today });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.history?.count, 3);
  assert.equal(rows[0]?.history?.typicalDays, 61);
  assert.equal(rows[0]?.history?.targetKm, 13000);
  assert.equal(rows[0]?.basis, "historyMileage");
  assert.equal(rows[0]?.date, "2026-05-11");
  assert.equal(servicePredictions([{ ...task, dueDate: "2026-05-03" }], records, readings, today).rows[0]?.basis, "plan");
  assert.equal(servicePredictions([{ ...task, dueOdometerKm: 12400 }], records, readings, today).rows[0]?.basis, "plannedMileage");
});

test("missing mileage, rollbacks and stale data retain the independent calendar signal", () => {
  for (const series of [[], readings.slice(0, 1), [...readings, reading("2026-04-18", 9200)],
    [...readings, reading("2026-05-02", 12300)], [reading("2026-03-01", 9000), reading("2026-04-01", 10000)],
    [reading("2026-04-30", 10000), reading(today, 11000)]]) {
    const { rate, rows } = servicePredictions([task], records, series, today);
    assert.equal(rate, null);
    assert.equal(rows[0]?.basis, "historyTime");
    assert.equal(rows[0]?.date, "2026-06-01");
  }
  for (const value of [null, 2500]) {
    const row = servicePredictions([task], [records[0]!, records[1]!, log("2026-02-01", value)], readings, today).rows[0];
    assert.equal(row?.history?.targetKm, null);
    assert.equal(row?.basis, "historyTime");
  }
});

test("avoids predictions from sparse records, superseded completions or very distant mileage", () => {
  const newer = { ...task, lastDoneDate: "2026-04-20" };
  const { rows } = servicePredictions([newer], records, [], today);
  assert.equal(rows[0]?.history, null);
  assert.equal(rows[0]?.date, null);
  const distant = { ...task, dueOdometerKm: 1000000 };
  const sparse = servicePredictions([distant], records.slice(0, 2), readings, today);
  assert.equal(sparse.rows[0]?.date, null);
  assert.equal(sparse.rows[0]?.history, null);
});

test("uses a median robust to an isolated long interval, measured from the last observed reading", () => {
  const row = servicePredictions([task], [...records, log("2024-01-01", 0)],
    [reading("2026-04-10", 10000), reading("2026-04-30", 12000)], today).rows[0];
  assert.equal(row?.history?.typicalDays, 62);
  assert.equal(row?.history?.typicalKm, 3000);
  assert.equal(row?.date, "2026-05-10");
});

test("a known overdue task takes precedence even without recent mileage", () => {
  const overdue = { ...task, status: "overdue" as const };
  const [row] = servicePredictions([overdue], records, [], today).rows;
  assert.equal(row?.date, today);
  assert.equal(row?.basis, "overdue");
});

test("shows the scheduled date for a date-only service before it is due", () => {
  const dateOnly = { ...task, dueDate: "2026-05-20", dueOdometerKm: null, intervalKm: null };
  const [row] = servicePredictions([dateOnly], [], [], today).rows;
  assert.equal(row?.basis, "plan");
  assert.equal(row?.date, dateOnly.dueDate);
});
