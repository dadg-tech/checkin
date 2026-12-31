import assert from "node:assert/strict";
import test from "node:test";
import type { ForecastEntry, MonthlyPlanItem } from "@shared/types";
import { reportTasks } from "./monthly-report.ts";

const task: MonthlyPlanItem = {
  targetType: "maintenance", targetId: 7, title: "Spark plugs", date: "2027-01-11", amountKopecks: 1_800_000,
};
const early: ForecastEntry = {
  itemId: 7, title: task.title, date: "2027-01-09", amountKopecks: 1_800_000, reason: "mileage", source: "plan",
};

test("monthly report pairs the next task by maintenance ID and keeps later occurrences", () => {
  const repeat = { ...early, date: "2027-02-09" };
  const other = { ...early, itemId: 8 };
  const insurance = { ...task, targetType: "insurance" };
  const result = reportTasks([insurance, task], [other, early, repeat]);
  assert.deepEqual(result.planned, [{ item: insurance, forecast: undefined }, { item: task, forecast: early }]);
  assert.deepEqual(result.forecast, [other, repeat]);
});

test("estimated costs without a maintenance ID match by date and title before limiting the forecast", () => {
  const tax = { date: early.date, title: "Tax", estimated: true };
  const estimate = { ...early, itemId: 0, title: "Tax", source: "estimated" as const, reason: "estimated" as const };
  const costs = Array.from({ length: 5 }, (_, i) => ({ ...estimate, title: "Cost " + i }));
  const result = reportTasks([tax], [estimate, ...costs]);
  assert.deepEqual(result.planned[0]?.forecast, estimate);
  assert.deepEqual(result.forecast, costs.slice(0, 4));
});
