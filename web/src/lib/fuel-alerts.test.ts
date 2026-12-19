import assert from "node:assert/strict";
import test from "node:test";
import { fuelAlerts } from "./fuel-alerts.ts";

function series(...rates: (number | null)[]) {
  return rates.map((litersPer100Km, i) => ({
    date: "2025-01-" + String(i + 2).padStart(2, "0"),
    startDate: "2025-01-" + String(i + 1).padStart(2, "0"),
    litersPer100Km, expenseId: i + 1,
  }));
}

test("compares full-tank intervals, excludes the current reading, and keeps 15% inclusive as normal", () => {
  assert.deepEqual(fuelAlerts(series(8, 8, 16)), []);
  assert.deepEqual(fuelAlerts(series(7, 8, 9, 9.2)), []);
  const readings = series(7, 8, 9, 10);
  assert.deepEqual(fuelAlerts(readings), [{
    interval: readings[3], sampleSize: 3, reference: 8, changePercent: 25,
  }]);
});

test("missing fills and broken readings require a fresh baseline", () => {
  for (const broken of [null, 0, -1, NaN, Infinity]) {
    assert.deepEqual(fuelAlerts(series(8, 8, 8, broken, 15)), []);
  }
  const values = series(8, 8, 8, 15);
  values[3]!.startDate = "2025-01-02";
  assert.deepEqual(fuelAlerts(values), []);
  assert.equal(fuelAlerts(series(8, null, 8, 8, 8, 15)).length, 1);
});

test("partial fills are counted only through their completed API interval and old rates expire", () => {
  const values = series(8, 8, 8, 10);
  // The final interval, with any intermediate partial fills already included,
  // ends exactly 90 days after the first reading.
  values[3]!.date = "2025-04-02";
  assert.equal(fuelAlerts(values).length, 1);
  values[3]!.date = "2025-04-03";
  assert.deepEqual(fuelAlerts(values), []);
});

test("a sharp drop can reveal omitted volume and a 15% drop is still ordinary", () => {
  assert.deepEqual(fuelAlerts(series(8, 8, 8, 6.8)), []);
  assert.equal(fuelAlerts(series(8, 8, 8, 6))[0]?.changePercent, -25);
});

test("rounds a 5.65 baseline to 5.7 before testing for anomalies", () => {
  assert.deepEqual(fuelAlerts(series(4.5, 4.5, 7.9, 5.7, 6.5)), []);
  assert.equal(fuelAlerts(series(4.5, 4.5, 7.9, 5.7, 7))[0]?.reference, 5.7);
});
