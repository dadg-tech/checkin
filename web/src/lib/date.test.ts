import assert from "node:assert/strict";
import test from "node:test";
import {
  daysBetweenIsoDates,
  daysSinceIsoDate,
  formatDateRangeRu,
  formatDateRu,
  formatMonthRu,
  isValidIsoDate,
  shiftMonth,
  yesterdayIso,
} from "./date.ts";

test("isValidIsoDate validates calendar dates including leap years", () => {
  assert.equal(isValidIsoDate("2026-12-11"), true);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2026-02-29"), false);
  assert.equal(isValidIsoDate("2026-13-01"), false);
  assert.equal(isValidIsoDate("2026-12-32"), false);
  assert.equal(isValidIsoDate("11.12.2026"), false);
});

test("shiftMonth wraps cleanly across year boundaries", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-06", -6), "2025-12");
  assert.equal(shiftMonth("2026-11", 1), "2026-12");
});

test("Russian date and month formatters output readable strings", () => {
  assert.equal(formatMonthRu("2026-12"), "Декабрь 2026");
  assert.equal(formatDateRu("2026-12-09", 2026), "9 дек");
  assert.equal(formatDateRu("2025-12-09", 2026), "9 дек 2025");
});

test("Russian intervals keep the year when the start predates the chart year", () => {
  assert.equal(formatDateRangeRu("2026-12-07", "2026-12-07", 2026), "7 декабря");
  assert.equal(formatDateRangeRu("2026-12-07", "2026-12-12", 2026), "7–12 декабря");
  assert.equal(formatDateRangeRu("2026-11-30", "2026-12-01", 2026), "30 ноября – 1 декабря");
  assert.match(formatDateRangeRu("2025-12-30", "2026-01-02", 2026), /^30 декабря 2025.* – 2 января$/);
});

test("yesterdayIso handles month, leap-year, and year boundaries in local time", () => {
  assert.equal(yesterdayIso(new Date(2026, 11, 11, 23, 45)), "2026-12-10");
  assert.equal(yesterdayIso(new Date(2026, 2, 1, 0, 5)), "2026-02-28");
  assert.equal(yesterdayIso(new Date(2024, 2, 1, 12, 0)), "2024-02-29");
  assert.equal(yesterdayIso(new Date(2026, 0, 1, 0, 1)), "2025-12-31");
});

test("daysBetweenIsoDates counts whole UTC calendar days without DST skew", () => {
  assert.equal(daysBetweenIsoDates("2026-03-08", "2026-03-09"), 1);
  assert.equal(daysBetweenIsoDates("2026-11-01", "2026-11-02"), 1);
  assert.equal(daysBetweenIsoDates("2026-03-01", "2026-04-01"), 31);
  assert.equal(daysBetweenIsoDates("2026-12-11", "2026-12-11"), 0);
  assert.equal(daysBetweenIsoDates("2026-12-11", "2026-12-09"), -2);
  assert.equal(daysBetweenIsoDates("2026-02-29", "2026-03-01"), null);
  assert.equal(daysBetweenIsoDates("2026-03-01", "bad-date"), null);
});

test("daysSinceIsoDate returns elapsed days or null when missing or invalid", () => {
  assert.equal(daysSinceIsoDate("2026-12-01", "2026-12-11"), 10);
  assert.equal(daysSinceIsoDate(null, "2026-12-11"), null);
  assert.equal(daysSinceIsoDate(undefined, "2026-12-11"), null);
  assert.equal(daysSinceIsoDate("", "2026-12-11"), null);
  assert.equal(daysSinceIsoDate("2026-02-29", "2026-12-11"), null);
});
