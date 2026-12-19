import assert from "node:assert/strict";
import test from "node:test";
import { pairYoYMonths, shiftMonthYear } from "./yoy-trend.ts";

const OPTIONS = { currentMonth: "2026-12" } as const;

test("shiftMonthYear shifts by whole years and keeps the month", () => {
  assert.equal(shiftMonthYear("2026-12", -1), "2025-12");
  assert.equal(shiftMonthYear("2026-01", 1), "2027-01");
  assert.equal(shiftMonthYear("2024-06", -2), "2022-06");
  assert.equal(shiftMonthYear("invalid", -1), "invalid");
  assert.equal(shiftMonthYear("2026-13", -1), "2026-13");
});

test("pairYoYMonths aligns each month with M - 1 year and computes deltas", () => {
  const result = pairYoYMonths(
    [
      { month: "2026-01", totalKopecks: 1_120_000, entryCount: 4 },
      { month: "2026-02", totalKopecks: 330_000, entryCount: 2 },
      { month: "2026-03", totalKopecks: 500_000, entryCount: 1 },
    ],
    [
      { month: "2025-01", totalKopecks: 1_000_000, entryCount: 3 },
      { month: "2025-02", totalKopecks: 0, entryCount: 0 },
      { month: "2024-12", totalKopecks: 999_999, entryCount: 9 },
    ],
    OPTIONS,
  );

  assert.deepEqual(result.months, [
    {
      month: "2026-01",
      previousMonth: "2025-01",
      currentKopecks: 1_120_000,
      previousKopecks: 1_000_000,
      entryCount: 4,
      previousEntryCount: 3,
      deltaKopecks: 120_000,
      deltaPercent: 12,
      inProgress: false,
    },
    {
      month: "2026-02",
      previousMonth: "2025-02",
      currentKopecks: 330_000,
      previousKopecks: 0,
      entryCount: 2,
      previousEntryCount: 0,
      deltaKopecks: 330_000,
      deltaPercent: null,
      inProgress: false,
    },
    {
      month: "2026-03",
      previousMonth: "2025-03",
      currentKopecks: 500_000,
      previousKopecks: 0,
      entryCount: 1,
      previousEntryCount: 0,
      deltaKopecks: 500_000,
      deltaPercent: null,
      inProgress: false,
    },
  ]);

  assert.equal(result.currentTotalKopecks, 1_950_000);
  assert.equal(result.previousTotalKopecks, 1_000_000);
  assert.equal(result.totalDeltaKopecks, 950_000);
  assert.equal(result.totalDeltaPercent, 95);
  assert.equal(result.inProgressMonth, null);
});

test("pairYoYMonths excludes the in-progress current month from window totals", () => {
  const result = pairYoYMonths(
    [
      { month: "2026-11", totalKopecks: 800_000, entryCount: 3 },
      { month: "2026-12", totalKopecks: 100_000, entryCount: 1 },
    ],
    [
      { month: "2025-11", totalKopecks: 700_000, entryCount: 2 },
      { month: "2025-12", totalKopecks: 900_000, entryCount: 4 },
    ],
    { currentMonth: "2026-12" },
  );

  assert.equal(result.inProgressMonth, "2026-12");
  assert.equal(result.months[0]?.inProgress, false);
  assert.equal(result.months[1]?.inProgress, true);
  assert.equal(result.months[1]?.deltaPercent, -89);
  assert.equal(result.currentTotalKopecks, 800_000);
  assert.equal(result.previousTotalKopecks, 700_000);
  assert.equal(result.totalDeltaKopecks, 100_000);
  assert.equal(result.totalDeltaPercent, 14);

  const pastWindow = pairYoYMonths(
    [{ month: "2026-11", totalKopecks: 800_000, entryCount: 3 }],
    [{ month: "2025-11", totalKopecks: 700_000, entryCount: 2 }],
    { currentMonth: "2026-12" },
  );
  assert.equal(pastWindow.inProgressMonth, null);
  assert.equal(pastWindow.currentTotalKopecks, 800_000);
});

test("pairYoYMonths rounds percentages like the server and keeps decrease sign", () => {
  const result = pairYoYMonths(
    [{ month: "2026-05", totalKopecks: 750_000, entryCount: 1 }],
    [{ month: "2025-05", totalKopecks: 1_000_000, entryCount: 2 }],
    OPTIONS,
  );
  assert.equal(result.months[0]?.deltaKopecks, -250_000);
  assert.equal(result.months[0]?.deltaPercent, -25);
  assert.equal(result.totalDeltaPercent, -25);

  const rounded = pairYoYMonths(
    [{ month: "2026-05", totalKopecks: 1_450_000, entryCount: 1 }],
    [{ month: "2025-05", totalKopecks: 1_120_000, entryCount: 1 }],
    OPTIONS,
  );
  assert.equal(rounded.months[0]?.deltaPercent, 29);
});

test("pairYoYMonths leaves total percent null when previous window total is zero", () => {
  const result = pairYoYMonths(
    [{ month: "2026-05", totalKopecks: 100_000, entryCount: 1 }],
    [{ month: "2025-05", totalKopecks: 0, entryCount: 0 }],
    OPTIONS,
  );
  assert.equal(result.previousTotalKopecks, 0);
  assert.equal(result.currentTotalKopecks, 100_000);
  assert.equal(result.totalDeltaKopecks, 100_000);
  assert.equal(result.totalDeltaPercent, null);
});
