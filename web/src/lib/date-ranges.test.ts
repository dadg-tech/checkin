import assert from "node:assert/strict";
import test from "node:test";
import { computePresetRanges, monthComparisonRange } from "./date-ranges.ts";

test("month comparisons use equal elapsed days and omit a missing comparison day", () => {
  assert.deepEqual(monthComparisonRange("2026-01", "2026-01-12"), {
    from: "2026-01-01", to: "2026-01-12", compareFrom: "2025-12-01", compareTo: "2025-12-12",
  });
  assert.equal(monthComparisonRange("2026-03", "2026-03-29"), null);
  assert.equal(monthComparisonRange("2024-03", "2024-03-29")?.compareTo, "2024-02-29");
  assert.equal(monthComparisonRange("2026-03", "2026-02-12"), null);
  assert.deepEqual(monthComparisonRange("2026-03", "2026-04-01"), computePresetRanges("month_prev", "2026-03"));
});

test("computePresetRanges handles month_prev across year boundary and leap years", () => {
  const jan = computePresetRanges("month_prev", "2026-01");
  assert.deepEqual(jan, {
    from: "2026-01-01",
    to: "2026-01-31",
    compareFrom: "2025-12-01",
    compareTo: "2025-12-31",
  });

  const marLeap = computePresetRanges("month_prev", "2024-03");
  assert.deepEqual(marLeap, {
    from: "2024-03-01",
    to: "2024-03-31",
    compareFrom: "2024-02-01",
    compareTo: "2024-02-29",
  });
});

test("computePresetRanges handles month_yoy, quarter_prev, and year_yoy", () => {
  const yoy = computePresetRanges("month_yoy", "2026-12");
  assert.deepEqual(yoy, {
    from: "2026-12-01",
    to: "2026-12-31",
    compareFrom: "2025-12-01",
    compareTo: "2025-12-31",
  });

  const q = computePresetRanges("quarter_prev", "2026-12");
  assert.deepEqual(q, {
    from: "2026-10-01",
    to: "2026-12-31",
    compareFrom: "2026-07-01",
    compareTo: "2026-09-30",
  });

  const yr = computePresetRanges("year_yoy", "2026-06");
  assert.deepEqual(yr, {
    from: "2026-01-01",
    to: "2026-12-31",
    compareFrom: "2025-01-01",
    compareTo: "2025-12-31",
  });
});
