import assert from "node:assert/strict";
import test from "node:test";
import { followUpKeys } from "./assistant-followups.ts";

const sources = {
  expenses: "Расходы · ",
  maintenanceSchedule: "План ТО и документов",
  nextItemsPrefix: "Следующие сроки до ",
  maintenancePlan: "План ТО",
};

test("estimate answers keep no follow-up chips", () => {
  assert.deepEqual(followUpKeys({ source: "Смета", estimateText: "Замена масла 5000" }, sources), []);
});

test("expense answers suggest maintenance and mileage", () => {
  assert.deepEqual(followUpKeys({ source: "Расходы · Декабрь 2026" }, sources), ["maintenance", "mileage"]);
});

test("maintenance answers suggest cost estimate and yearly expenses", () => {
  assert.deepEqual(followUpKeys({ source: "План ТО и документов" }, sources), ["costEstimate", "annual"]);
  assert.deepEqual(followUpKeys({ source: "Следующие сроки до 100 000 км" }, sources), ["costEstimate", "annual"]);
  assert.deepEqual(followUpKeys({ source: "План ТО" }, sources), ["costEstimate", "annual"]);
});

test("other answers fall back to maintenance and yearly expenses", () => {
  assert.deepEqual(followUpKeys({ source: "Гарантии" }, sources), ["maintenance", "annual"]);
});
