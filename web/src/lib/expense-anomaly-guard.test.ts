import assert from "node:assert/strict";
import test from "node:test";
import type { Expense, ExpenseCategory } from "@shared/types";
import { computeFuelRefuelInsight, detectExpenseAnomalies } from "./expense-anomaly-guard.ts";

function expense(input: Partial<Expense> & { id: number; amountKopecks: number }): Expense {
  const { id, amountKopecks, ...overrides } = input;
  const category: ExpenseCategory = overrides.category ?? "service";
  return {
    date: "2026-12-01",
    category,
    liters: null,
    odometerKm: null,
    isFullTank: false,
    missedPrevious: false,
    comment: "",
    source: "manual",
    attachmentCount: 0,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
    ...overrides,
    id,
    amountKopecks,
  };
}

test("detectExpenseAnomalies flags amount spike using exact median of at least three expenses", () => {
  const recent = [
    expense({ id: 1, category: "service", amountKopecks: 100_000 }),
    expense({ id: 2, category: "service", amountKopecks: 200_000 }),
    expense({ id: 3, category: "service", amountKopecks: 300_000 }),
  ];
  const spike = detectExpenseAnomalies({
    category: "service",
    amountKopecks: 450_000,
    date: "2026-12-17",
    recentExpenses: recent,
  });
  assert.equal(spike.length, 1);
  assert.equal(spike[0]?.kind, "amount_spike");
  assert.equal(spike[0]?.title, "Сумма больше обычного — случайно лишний ноль?");
  assert.ok(spike[0]?.detail.includes("4\u00A0500\u00A0₽"));
  assert.ok(spike[0]?.detail.includes("2\u00A0000\u00A0₽"));

  // Median of even-sized history averages the two middle values, so 2x of 2 000 ₽ is not exceeded.
  const even = detectExpenseAnomalies({
    category: "service",
    amountKopecks: 300_000,
    date: "2026-12-17",
    recentExpenses: [...recent, expense({ id: 4, category: "service", amountKopecks: 200_000 })],
  });
  assert.equal(even.some((warning) => warning.kind === "amount_spike"), false);

  // Below three history rows, refunds, and the edited row are ignored.
  const ignored = detectExpenseAnomalies({
    category: "service",
    amountKopecks: 900_000,
    date: "2026-12-17",
    editingExpenseId: 3,
    recentExpenses: [
      expense({ id: 1, category: "service", amountKopecks: 100_000 }),
      expense({ id: 2, category: "service", amountKopecks: 100_000 }),
      expense({ id: 3, category: "service", amountKopecks: 100_000 }),
      expense({ id: 4, category: "service", amountKopecks: 100_000, isRefund: true }),
      expense({ id: 5, category: "service", amountKopecks: 100_000, refundOfExpenseId: 1 }),
    ],
  });
  assert.equal(ignored.some((warning) => warning.kind === "amount_spike"), false);
});

test("detectExpenseAnomalies flags fuel liters over tank volume", () => {
  const warnings = detectExpenseAnomalies({
    category: "fuel",
    amountKopecks: 300_000,
    date: "2026-12-17",
    liters: 60.5,
    tankVolumeLiters: 50,
  });
  assert.deepEqual(warnings, [{
    kind: "liters_over_tank",
    title: "Литров больше объёма бака — случайно лишний ноль?",
    detail: "Указано 60,5\u00A0л при объёме бака 50\u00A0л",
  }]);

  assert.equal(detectExpenseAnomalies({
    category: "fuel",
    amountKopecks: 300_000,
    date: "2026-12-17",
    liters: 50,
    tankVolumeLiters: 50,
  }).length, 0);
  assert.equal(detectExpenseAnomalies({
    category: "service",
    amountKopecks: 300_000,
    date: "2026-12-17",
    liters: 60,
    tankVolumeLiters: 50,
  }).length, 0);
});

test("detectExpenseAnomalies warns about possible duplicates when adding or editing", () => {
  const recent = [expense({ id: 10, category: "fuel", amountKopecks: 250_000, date: "2026-12-17" })];
  const duplicate = detectExpenseAnomalies({
    category: "fuel",
    amountKopecks: 250_000,
    date: "2026-12-17",
    recentExpenses: recent,
  });
  assert.deepEqual(duplicate.map((warning) => warning.kind), ["possible_duplicate"]);
  assert.equal(duplicate[0]?.title, "Похоже на дубль");
  assert.equal(duplicate[0]?.detail, "За 2026-12-17 уже записан такой же расход на 2\u00A0500\u00A0₽");

  assert.equal(detectExpenseAnomalies({
    category: "fuel",
    amountKopecks: 250_000,
    date: "2026-12-17",
    recentExpenses: recent,
    editingExpenseId: 10,
  }).some((warning) => warning.kind === "possible_duplicate"), false);

  assert.equal(detectExpenseAnomalies({
    category: "fuel",
    amountKopecks: 250_000,
    date: "2026-12-17",
    recentExpenses: recent,
    editingExpenseId: 9,
  }).some((warning) => warning.kind === "possible_duplicate"), true);

  assert.equal(detectExpenseAnomalies({
    category: "fuel",
    amountKopecks: 250_000,
    date: "2026-12-17",
    recentExpenses: [
      expense({ id: 10, category: "fuel", amountKopecks: 250_000, date: "2026-12-17", isRefund: true }),
    ],
  }).length, 0);
});

test("incomplete or partial fills use the stored rate without reading fuel history", () => {
  const recentExpenses = [expense({ id: 1, amountKopecks: 10000 })];
  Object.defineProperty(recentExpenses, 0, { get() { assert.fail("unexpected history scan"); } });
  for (const fill of [
    {}, { liters: 10, isFullTank: true }, { odometerKm: 500, isFullTank: true },
    { liters: 10, odometerKm: 500 }, { liters: 10, odometerKm: 500, isFullTank: true, missedPrevious: true },
  ]) {
    const insight = computeFuelRefuelInsight({
      ...fill, recentExpenses, fuelStats: { avgLitersPer100Km: 8, lastPricePerLiterKopecks: null },
    });
    assert.equal(insight.effectiveConsumption, 8);
    assert.equal(insight.filledRangeKm, fill.liters ? 125 : null);
  }
});

test("computeFuelRefuelInsight uses live full-tank consumption and flags >15% anomaly", () => {
  const insight = computeFuelRefuelInsight({
    liters: 45,
    odometerKm: 50_500,
    isFullTank: true,
    lastFullTankOdometerKm: 50_000,
    tankVolumeLiters: 60,
    fuelStats: {
      avgLitersPer100Km: 9.5,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 8,
      consumptionAnomalyPercent: null,
    },
  });
  assert.equal(insight.effectiveConsumption, 9);
  assert.equal(insight.estimatedRangeKm, 667);
  assert.equal(insight.filledRangeKm, null);
  assert.equal(insight.anomalyPercent, null); // 12.5% is not above 15%.

  const high = computeFuelRefuelInsight({
    liters: 55,
    odometerKm: 50_500,
    isFullTank: true,
    lastFullTankOdometerKm: 50_000,
    tankVolumeLiters: 60,
    fuelStats: {
      avgLitersPer100Km: 9.5,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 8,
    },
  });
  assert.equal(high.effectiveConsumption, 11);
  assert.equal(high.anomalyPercent, 38); // (11 - 8) / 8 = 37.5% -> 38%.
});

test("computeFuelRefuelInsight accumulates partial fills and resets on missed or unknown fills", () => {
  const full = expense({
    id: 1, category: "fuel", amountKopecks: 200_000, date: "2026-01-01",
    liters: 40, odometerKm: 50_000, isFullTank: true,
  });
  const partial = expense({
    id: 2, category: "fuel", amountKopecks: 100_000, date: "2026-01-05",
    liters: 20, odometerKm: 50_300, isFullTank: false,
  });
  const accumulated = computeFuelRefuelInsight({
    liters: 25,
    odometerKm: 50_500,
    isFullTank: true,
    date: "2026-01-10",
    recentExpenses: [partial, full],
  });
  assert.equal(accumulated.effectiveConsumption, 9); // (20 + 25) / 500 km.

  const missed = expense({
    id: 3, category: "fuel", amountKopecks: 80_000, date: "2026-01-06",
    liters: 15, odometerKm: 50_450, isFullTank: false, missedPrevious: true,
  });
  const afterMissed = computeFuelRefuelInsight({
    liters: 25,
    odometerKm: 50_500,
    isFullTank: true,
    date: "2026-01-10",
    recentExpenses: [full, partial, missed],
  });
  assert.equal(afterMissed.effectiveConsumption, null);

  const missedFull = expense({
    id: 4, category: "fuel", amountKopecks: 80_000, date: "2026-01-06",
    liters: 30, odometerKm: 50_300, isFullTank: true, missedPrevious: true,
  });
  const afterMissedFull = computeFuelRefuelInsight({
    liters: 20,
    odometerKm: 50_500,
    isFullTank: true,
    date: "2026-01-10",
    recentExpenses: [full, partial, missedFull],
  });
  assert.equal(afterMissedFull.effectiveConsumption, 10);

  const unknown = expense({
    id: 5, category: "fuel", amountKopecks: 80_000, date: "2026-01-06",
    liters: 15, odometerKm: 50_400, isFullTank: false, tankStatus: "unknown",
  });
  const afterUnknown = computeFuelRefuelInsight({
    liters: 25,
    odometerKm: 50_500,
    isFullTank: true,
    date: "2026-01-10",
    recentExpenses: [full, partial, unknown],
  });
  assert.equal(afterUnknown.effectiveConsumption, null);

  const monthPrecision = expense({
    id: 6, category: "fuel", amountKopecks: 80_000, date: "2026-01-06",
    liters: 15, odometerKm: 50_400, isFullTank: true, datePrecision: "month",
  });
  const afterMonthPrecision = computeFuelRefuelInsight({
    liters: 25,
    odometerKm: 50_500,
    isFullTank: true,
    date: "2026-01-10",
    recentExpenses: [full, partial, monthPrecision],
  });
  assert.equal(afterMonthPrecision.effectiveConsumption, null);
});

test("computeFuelRefuelInsight excludes later same-day fills when previewing an edited expense", () => {
  const anchor = expense({
    id: 1, category: "fuel", amountKopecks: 200_000, date: "2026-01-01",
    liters: 40, odometerKm: 50_000, isFullTank: true,
  });
  const edited = expense({
    id: 2, category: "fuel", amountKopecks: 200_000, date: "2026-01-10",
    liters: 40, odometerKm: 50_500, isFullTank: true,
  });
  const laterSameDay = expense({
    id: 3, category: "fuel", amountKopecks: 200_000, date: "2026-01-10",
    liters: 40, odometerKm: 51_000, isFullTank: true,
  });
  const insight = computeFuelRefuelInsight({
    liters: 40,
    odometerKm: 50_500,
    isFullTank: true,
    date: "2026-01-10",
    editingExpenseId: 2,
    tankVolumeLiters: 60,
    recentExpenses: [anchor, edited, laterSameDay],
  });
  assert.equal(insight.effectiveConsumption, 8);
  assert.equal(insight.estimatedRangeKm, 750);
});

test("computeFuelRefuelInsight uses the exact +15% threshold without float drift", () => {
  const exact = computeFuelRefuelInsight({
    fuelStats: {
      avgLitersPer100Km: 13.8,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 12,
    },
  });
  assert.equal(exact.effectiveConsumption, 13.8);
  assert.equal(exact.anomalyPercent, null);

  const above = computeFuelRefuelInsight({
    fuelStats: {
      avgLitersPer100Km: 13.9,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 12,
    },
  });
  assert.equal(above.anomalyPercent, 16);
});

test("computeFuelRefuelInsight falls back to average or baseline and server anomaly", () => {
  const fromAvg = computeFuelRefuelInsight({
    liters: 45,
    tankVolumeLiters: 60,
    fuelStats: {
      avgLitersPer100Km: 10,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 8,
    },
  });
  assert.equal(fromAvg.effectiveConsumption, 10);
  assert.equal(fromAvg.estimatedRangeKm, 600);
  assert.equal(fromAvg.anomalyPercent, 25);

  const filled = computeFuelRefuelInsight({
    liters: 45,
    isFullTank: false,
    fuelStats: {
      avgLitersPer100Km: 9,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 8,
      consumptionAnomalyPercent: 18,
    },
  });
  assert.equal(filled.effectiveConsumption, 9);
  assert.equal(filled.estimatedRangeKm, null);
  assert.equal(filled.filledRangeKm, 500);
  assert.equal(filled.anomalyPercent, 18);

  const baselineOnly = computeFuelRefuelInsight({
    liters: 20,
    tankVolumeLiters: 50,
    fuelStats: {
      avgLitersPer100Km: null,
      lastPricePerLiterKopecks: null,
      baseline90dLitersPer100Km: 10,
    },
  });
  assert.equal(baselineOnly.effectiveConsumption, null);
  assert.equal(baselineOnly.estimatedRangeKm, 500);
  assert.equal(baselineOnly.anomalyPercent, null);

  const noData = computeFuelRefuelInsight({});
  assert.deepEqual(noData, {
    estimatedRangeKm: null,
    filledRangeKm: null,
    effectiveConsumption: null,
    anomalyPercent: null,
  });
});
