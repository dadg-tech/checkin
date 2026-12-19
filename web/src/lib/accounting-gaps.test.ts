import assert from "node:assert/strict";
import test from "node:test";
import {
  detectAccountingGaps,
  type AccountingGapExpense,
  type AccountingGapReading,
} from "./accounting-gaps.ts";

function expense(overrides: Partial<AccountingGapExpense> = {}): AccountingGapExpense {
  return {
    date: "2026-12-10",
    category: "fuel",
    odometerKm: null,
    ...overrides,
  };
}

function reading(odometerKm: number, recordedDate: string): AccountingGapReading {
  return { odometerKm, recordedDate };
}

test("detects a 1000+ km odometer span with no fuel expenses", () => {
  const gap = detectAccountingGaps({
    expenses: [],
    readings: [reading(50_000, "2026-01-01"), reading(51_500, "2026-03-01")],
    today: "2026-03-02",
  });
  assert.deepEqual(gap, {
    kind: "odometer_without_fuel",
    key: "odometer_without_fuel:2026-01-01:2026-03-01:1500",
    deltaKm: 1500,
    fromDate: "2026-01-01",
    toDate: "2026-03-01",
  });
});

test("ignores odometer spans under 1000 km", () => {
  const gap = detectAccountingGaps({
    expenses: [],
    readings: [reading(50_000, "2026-01-01"), reading(50_999, "2026-03-01")],
    today: "2026-03-02",
  });
  assert.equal(gap, null);
});

test("fuel recorded inside the odometer window suppresses the gap", () => {
  const gap = detectAccountingGaps({
    expenses: [expense({ date: "2026-02-01", odometerKm: 50_700 })],
    readings: [reading(50_000, "2026-01-01"), reading(51_500, "2026-03-01")],
    today: "2026-03-02",
  });
  assert.equal(gap, null);
});

test("compares the last fuel odometer against the latest reading", () => {
  const gap = detectAccountingGaps({
    expenses: [expense({ date: "2026-01-10", odometerKm: 40_000 })],
    readings: [reading(41_600, "2026-05-01")],
    today: "2026-05-02",
  });
  assert.deepEqual(gap, {
    kind: "odometer_without_fuel",
    key: "odometer_without_fuel:2026-01-10:2026-05-01:1600",
    deltaKm: 1600,
    fromDate: "2026-01-10",
    toDate: "2026-05-01",
  });
});

test("handles unsorted readings and refunds", () => {
  const gap = detectAccountingGaps({
    expenses: [
      expense({ date: "2026-01-15", odometerKm: 50_100, isRefund: true }),
    ],
    readings: [reading(52_000, "2026-04-01"), reading(50_000, "2026-01-01")],
    today: "2026-04-02",
  });
  assert.equal(gap?.kind, "odometer_without_fuel");
  assert.equal(gap?.kind === "odometer_without_fuel" ? gap.deltaKm : 0, 2000);
});

test("odometer gap outranks a stale ledger", () => {
  const gap = detectAccountingGaps({
    expenses: [expense({ date: "2026-01-01", odometerKm: 50_000 })],
    readings: [reading(50_000, "2026-01-01"), reading(51_200, "2026-03-01")],
    today: "2026-12-17",
  });
  assert.equal(gap?.kind, "odometer_without_fuel");
});

test("flags a stale ledger after 45 days without expenses", () => {
  const stale = detectAccountingGaps({
    expenses: [expense({ date: "2026-10-01", category: "service" })],
    readings: [],
    today: "2026-12-17",
  });
  assert.deepEqual(stale, {
    kind: "stale_ledger",
    key: "stale_ledger:2026-10-01",
    daysSinceLast: 77,
    lastDate: "2026-10-01",
  });

  const threshold = detectAccountingGaps({
    expenses: [expense({ date: "2026-11-02" })],
    readings: [],
    today: "2026-12-17",
  });
  assert.equal(threshold?.kind, "stale_ledger");
  assert.equal(threshold?.kind === "stale_ledger" ? threshold.daysSinceLast : 0, 45);

  const recent = detectAccountingGaps({
    expenses: [expense({ date: "2026-11-03" })],
    readings: [],
    today: "2026-12-17",
  });
  assert.equal(recent, null);
});

test("truncated history ignores readings before the earliest loaded expense", () => {
  const expenses = [expense({ date: "2026-02-01", category: "service" })];
  const readings = [reading(50_000, "2026-01-01"), reading(51_500, "2026-03-01")];

  const full = detectAccountingGaps({ expenses, readings, today: "2026-03-02" });
  assert.equal(full?.kind, "odometer_without_fuel");
  assert.equal(full?.kind === "odometer_without_fuel" ? full.deltaKm : 0, 1500);

  const truncated = detectAccountingGaps({
    expenses,
    readings,
    today: "2026-03-02",
    historyTruncated: true,
  });
  assert.equal(truncated, null);
});

test("truncated history still detects gaps inside the verified expense window", () => {
  const gap = detectAccountingGaps({
    expenses: [expense({ date: "2026-02-01", category: "service" })],
    readings: [
      reading(50_000, "2026-01-01"),
      reading(51_000, "2026-02-15"),
      reading(52_500, "2026-03-01"),
    ],
    today: "2026-03-02",
    historyTruncated: true,
  });
  assert.deepEqual(gap, {
    kind: "odometer_without_fuel",
    key: "odometer_without_fuel:2026-02-15:2026-03-01:1500",
    deltaKm: 1500,
    fromDate: "2026-02-15",
    toDate: "2026-03-01",
  });

  const noExpenses = detectAccountingGaps({
    expenses: [],
    readings: [reading(50_000, "2026-01-01"), reading(51_500, "2026-03-01")],
    today: "2026-03-02",
    historyTruncated: true,
  });
  assert.equal(noExpenses, null);
});

test("returns null with no expenses or invalid dates", () => {
  assert.equal(
    detectAccountingGaps({ expenses: [], readings: [reading(50_000, "bad")], today: "2026-12-17" }),
    null,
  );
  assert.equal(
    detectAccountingGaps({
      expenses: [expense({ date: "2026-02-29" })],
      readings: [],
      today: "2026-12-17",
    }),
    null,
  );
});
