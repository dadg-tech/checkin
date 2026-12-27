import assert from "node:assert/strict";
import { test } from "node:test";
import { dashboardMileageKm } from "./dashboard-mileage.ts";

test("dashboard OCR accepts an unambiguous whole odometer reading and converts miles", () => {
  assert.equal(dashboardMileageKm("ODO 84 210 km\nTrip A 123.4 km", 84_000), 84_210);
  assert.equal(dashboardMileageKm("Пробег: 84\u202f210 км", 0), 84_210);
  assert.equal(dashboardMileageKm("10000 mi", 0), 16_093);
  assert.equal(dashboardMileageKm("ODO 84210\nmi", 84_000), 135_523);
  assert.equal(dashboardMileageKm("ODO 84210\nкм", 84_000), 84_210);
  assert.equal(dashboardMileageKm("84210 km\nmiles", 84_000), null);
  assert.equal(dashboardMileageKm("ODO 84210", 84_000), null);
});

test("dashboard OCR rejects ambiguous, lower, and out-of-range readings", () => {
  for (const text of ["84210 km\n121 km", "Trip 124 km", "84210.1 km", "12000000", "0", "84200 km"]) {
    assert.equal(dashboardMileageKm(text, 84201), null, text);
  }
});
