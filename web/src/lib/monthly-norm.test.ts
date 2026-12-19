import assert from "node:assert/strict";
import test from "node:test";
import { monthlyComparison, monthlyPace } from "./monthly-norm.ts";

const month = {
  month: "2028-02",
  totalKopecks: 1_840_050,
  monthlyNorm: {
    regularKopecks: 2_000_000,
    reserveKopecks: 200_000,
    oneOffKopecks: 0,
    totalKopecks: 2_200_000,
    historyMonths: 12,
  },
};

test("shows the confirmed total immediately but only attributes overruns using fresh categories", () => {
  assert.equal(monthlyComparison(month), "Февраль 18 400,50 из ~22 000 ₽");
  const over = {
    ...month,
    totalKopecks: 3_240_050,
    monthlyNorm: {
      ...month.monthlyNorm,
      reason: { category: "wash" as const, totalKopecks: 1_400_000 },
    },
  };
  assert.equal(monthlyComparison(over), "Выше обычного · Мойка 14 000 ₽");
  assert.equal(monthlyComparison({ ...over, overviewTotalKopecks: 3_250_050 }), "Февраль 32 500,50 из ~22 000 ₽");
});

test("pace uses the calendar month and caps the bar without hiding an overrun", () => {
  const leapDay = new Date(2028, 1, 29);
  assert.equal(monthlyPace(month, leapDay)?.todayPercent, 100);
  assert.equal(monthlyPace(month, new Date(2028, 1, 1))?.todayPercent, 1 / 29 * 100);
  assert.deepEqual(monthlyPace({ ...month, overviewTotalKopecks: 2_200_001 }, leapDay), {
    norm: "22 000 ₽",
    regular: "20 000 ₽",
    reserve: "2 000 ₽",
    oneOff: "0 ₽",
    spentPercent: 100,
    todayPercent: 100,
    over: true,
  });
  assert.equal(monthlyPace(month, new Date(2028, 2, 1)), null);
});

test("one-off payments are removed from the regular pace", () => {
  const withOneOff = {
    ...month,
    totalKopecks: 3_240_050,
    monthlyNorm: { ...month.monthlyNorm, oneOffKopecks: 1_400_000 },
  };
  const pace = monthlyPace(withOneOff, new Date(2028, 1, 29));
  assert.equal(pace?.norm, "22 000 ₽");
  assert.equal(pace?.oneOff, "14 000 ₽");
  assert.equal(pace?.spentPercent, 83.63);
  assert.equal(pace?.over, false);
});

test("missing or empty norms preserve the original feedback", () => {
  for (const monthlyNorm of [undefined, { ...month.monthlyNorm, totalKopecks: 0 }]) {
    const summary = { ...month, monthlyNorm };
    assert.equal(monthlyPace(summary, new Date(2028, 1, 1)), null);
    assert.equal(monthlyComparison(summary), null);
  }
});
