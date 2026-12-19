import assert from "node:assert/strict";
import test from "node:test";
import type { CarIssue, MaintenanceItem } from "@shared/types";
import { healthIndex } from "./health-index.ts";

const today = "2026-12-01";
const reading = { odometerKm: 10000, odometerUpdatedAt: today };
const plan: MaintenanceItem = {
  id: 1, title: "Масло", notes: "", kind: "service", status: "ok", intervalMonths: null,
  intervalKm: null, dueOdometerKm: null, dueDate: "2027-01-01", daysRemaining: 31, kmRemaining: null,
  lastDoneDate: null, lastDoneOdometerKm: null, estimatedDueDate: null, remindDaysBefore: 14, remindKmBefore: 1000,
  createdAt: today, updatedAt: today,
};
const problem: CarIssue = {
  id: 1, title: "Стук", status: "open", severity: "medium", description: "", reportedDate: today,
  reportedOdometerKm: null, maintenanceItemId: null, resolvedAt: null, resolvedLogId: null,
  createdAt: today, updatedAt: today,
};

test("no score from an empty garage, documents, completed one-offs or issues alone", () => {
  const overview = { ...reading, items: [] };
  assert.equal(healthIndex(overview, [], today), null);
  assert.equal(healthIndex({ ...overview, items: [
    { ...plan, kind: "document", status: "overdue" },
    { ...plan, dueDate: null },
  ] }, [], today), null);
  assert.deepEqual(healthIndex(overview, [problem], today), { missing: "schedule" });
});

test("only mileage schedules require a positive odometer reading less than 30 days old", () => {
  const items = [{ ...plan, dueOdometerKm: 12000 }];
  for (const odometerUpdatedAt of [null, "2026-11-01", "2026-12-02"]) {
    assert.deepEqual(healthIndex({ ...reading, items, odometerUpdatedAt }, [], today), { missing: "reading" });
    assert.equal(healthIndex({ ...reading, items: [plan], odometerUpdatedAt }, [], today)?.score, 100);
  }
  assert.deepEqual(healthIndex({ ...reading, items, odometerKm: 0 }, [], today), { missing: "reading" });
  assert.equal(healthIndex({ ...reading, items, odometerUpdatedAt: "2026-11-02" }, [], today)?.score, 100);
});

test("server deadline statuses, open issues only, sorted deductions and a floor at zero", () => {
  const items: MaintenanceItem[] = [
    { ...plan, status: "due_soon" },
    { ...plan, id: 2, status: "overdue" },
    { ...plan, id: 3, kind: "document", status: "overdue" },
  ];
  const issues: CarIssue[] = [
    problem, { ...problem, id: 2, severity: "low" }, { ...problem, id: 3, severity: "high" },
    { ...problem, id: 4, status: "resolved" },
  ];
  const result = healthIndex({ ...reading, items }, issues, today);
  assert.equal(result?.score, 20);
  assert.equal(result.open, 3);
  assert.equal(result.planned, 2);
  assert.deepEqual(result.factors.map((factor) => factor.points), [35, 20, 15, 5, 5]);
  issues.push({ ...problem, id: 5, severity: "high" });
  assert.equal(healthIndex({ ...reading, items }, issues, today)?.score, 0);
});

test("a service linked to open issues only deducts the difference", () => {
  const overview = { ...reading, items: [{ ...plan, status: "overdue" as const }] };
  const linked = { ...problem, maintenanceItemId: plan.id };
  assert.deepEqual(healthIndex(overview, [linked], today)?.factors?.map((row) => row.points), [15, 5]);
  assert.equal(healthIndex(overview, [linked, { ...linked, id: 2 }], today)?.score, 70);
  assert.equal(healthIndex(overview, [{ ...linked, status: "resolved" }], today)?.score, 80);
});

test("individual improvements account for linked tasks and the zero floor", () => {
  const overview = { ...reading, items: [{ ...plan, status: "overdue" as const }] };
  const linked = { ...problem, maintenanceItemId: plan.id };
  const partial = healthIndex(overview, [linked], today);
  assert.equal(partial?.total, 20);
  assert.deepEqual(partial?.factors?.map(f => [f.kind, f.gain]), [["issue", 0], ["service", 5]]);
  const two = healthIndex(overview, [linked, { ...linked, id: 2 }], today);
  assert.deepEqual(two?.factors?.map(f => f.gain), [10, 10]);
  const high = Array.from({ length: 3 }, (_, i) => ({ ...problem, id: i, severity: "high" as const }));
  const capped = healthIndex(overview, high, today);
  assert.equal(capped?.score, 0);
  assert.equal(capped?.total, 125);
  assert.deepEqual(capped?.factors?.map(f => f.gain), [10, 10, 10, 0]);
});
