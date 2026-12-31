import assert from "node:assert/strict";
import test from "node:test";
import { formatDateRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { canPostponeByWeek, serviceReading, serviceTime } from "./ServiceData.ts";

test("only calendar tasks can move by a week without reviewing the mileage limit", () => {
  const dateOnly = { dueDate: "2026-12-01", dueOdometerKm: null, intervalKm: null };
  assert.equal(canPostponeByWeek(dateOnly), true);
  assert.equal(canPostponeByWeek({ ...dateOnly, dueOdometerKm: 55000 }), false);
  assert.equal(canPostponeByWeek({ ...dateOnly, intervalKm: 10000 }), false);
  assert.equal(canPostponeByWeek({ ...dateOnly, dueDate: null, dueOdometerKm: 55000 }), false);
  assert.equal(canPostponeByWeek({ ...dateOnly, dueDate: null }), false);
});

test("OBD readings use the local day, even across midnight", () => {
  const now = new Date(2026, 0, 1, 0, 15);
  const previous = new Date(2025, 11, 31, 23, 59);
  assert.equal(serviceReading(now.toISOString(), now), t("ServiceData.today") + ", " + serviceTime.format(now));
  assert.equal(serviceReading(previous.toISOString(), now), formatDateRu("2025-12-31", 0) + ", " + serviceTime.format(previous));
});
