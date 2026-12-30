import assert from "node:assert/strict";
import test from "node:test";
import type { MarketWatch } from "@shared/types";
import {
  calculateRepairVsSell,
  latestMarketPrice,
  REPAIR_SELL_VERDICT_LABELS,
  repairSellVerdict,
} from "./repair-vs-sell.ts";

function watch(prices: Array<[string, number]>, stale = false): MarketWatch {
  return {
    model: { id: "bmw/x5", make: "BMW", name: "X5" },
    year: 2021,
    sourceUrl: "",
    updatedAt: "",
    stale,
    months: prices.map(([month, priceKopecks]) => ({ month, priceKopecks, listingCount: 10 })),
  };
}

test("latest market price picks the newest valid month regardless of order", () => {
  const latest = latestMarketPrice(watch([
    ["2024-01", 200_000_000],
    ["2024-03", 180_000_000],
    ["2024-02", 190_000_000],
    ["2024-04", 0],
  ]));
  assert.deepEqual(latest, { priceKopecks: 180_000_000, month: "2024-03", stale: false });
  assert.equal(latestMarketPrice(null), null);
  assert.equal(latestMarketPrice(watch([])), null);
  assert.equal(latestMarketPrice(watch([["2024-01", -1]])), null);
});

test("repair vs sell computes burden share and verdict bands", () => {
  const result = calculateRepairVsSell({
    cost: { days: 365, serviceKopecks: 10_000_000 },
    watch: watch([["2026-01", 180_000_000]]),
    upcomingReserveKopecks: 8_000_000,
  });
  assert.ok(result);
  assert.equal(result.annualServiceKopecks, 10_000_000);
  assert.equal(result.upcomingReserveKopecks, 8_000_000);
  assert.equal(result.projectedBurdenKopecks, 18_000_000);
  assert.equal(result.marketPriceKopecks, 180_000_000);
  assert.equal(result.priceMonth, "2026-01");
  assert.equal(result.sharePercent, 10);
  assert.equal(result.barPercent, 10);
  assert.equal(result.verdict, "keep");
  assert.equal(result.verdictLabel, REPAIR_SELL_VERDICT_LABELS.keep);
  assert.equal(result.verdictLabel, "Рационально обслуживать");
});

test("thresholds are inclusive at 15% and 30% and switch above 30%", () => {
  assert.equal(repairSellVerdict(14.9), "keep");
  assert.equal(repairSellVerdict(15), "borderline");
  assert.equal(repairSellVerdict(30), "borderline");
  assert.equal(repairSellVerdict(30.1), "consider_sell");

  const borderline = calculateRepairVsSell({
    cost: { days: 365, serviceKopecks: 15_000_000 },
    watch: watch([["2026-02", 100_000_000]]),
    upcomingReserveKopecks: 0,
  });
  assert.equal(borderline?.verdict, "borderline");
  assert.equal(borderline?.verdictLabel, "Пограничная зона");

  const sell = calculateRepairVsSell({
    cost: { days: 365, serviceKopecks: 16_000_000 },
    watch: watch([["2026-02", 100_000_000]]),
    upcomingReserveKopecks: 15_000_000,
  });
  assert.equal(sell?.sharePercent, 31);
  assert.equal(sell?.verdict, "consider_sell");
  assert.equal(sell?.verdictLabel, "Повод сравнить с заменой");
});

test("includes unlinked repair/service spend from otherKopecks", () => {
  const result = calculateRepairVsSell({
    cost: { days: 365, serviceKopecks: 4_000_000, otherKopecks: 6_000_000 },
    watch: watch([["2026-01", 100_000_000]]),
    upcomingReserveKopecks: 0,
  });
  assert.equal(result?.annualServiceKopecks, 10_000_000);
  assert.equal(result?.projectedBurdenKopecks, 10_000_000);
  assert.equal(result?.sharePercent, 10);

  const refundBalance = calculateRepairVsSell({
    cost: { days: 365, serviceKopecks: 4_000_000, otherKopecks: -3_000_000 },
    watch: watch([["2026-01", 100_000_000]]),
    upcomingReserveKopecks: 1_000_000,
  });
  assert.equal(refundBalance?.annualServiceKopecks, 4_000_000);
  assert.equal(refundBalance?.projectedBurdenKopecks, 5_000_000);
});

test("annual service is annualized over the realized period and bar clamps at 100", () => {
  const result = calculateRepairVsSell({
    cost: { days: 73, serviceKopecks: 10_000 },
    watch: watch([["2026-01", 500_000]], true),
    upcomingReserveKopecks: 0,
  });
  assert.equal(result?.annualServiceKopecks, 50_000);
  assert.equal(result?.sharePercent, 10);
  assert.equal(result?.priceStale, true);

  const huge = calculateRepairVsSell({
    cost: { days: 365, serviceKopecks: 200_000_000 },
    watch: watch([["2026-01", 100_000_000]]),
    upcomingReserveKopecks: 0,
  });
  assert.equal(huge?.sharePercent, 200);
  assert.equal(huge?.barPercent, 100);
  assert.equal(huge?.verdict, "consider_sell");
});

test("a short period may project a high share, but cannot trigger a replacement verdict", () => {
  for (const days of [1, 30, 364]) {
    const result = calculateRepairVsSell({
      cost: { days, serviceKopecks: 40_000_000 },
      watch: watch([["2026-01", 100_000_000]]),
      upcomingReserveKopecks: 0,
    });
    assert.ok(result && result.sharePercent > 30);
    assert.equal(result.verdict, null);
    assert.equal(result.verdictLabel, null);
  }
});

test("index is unavailable without a positive market price", () => {
  const cost = { days: 365, serviceKopecks: 10_000_000 };
  assert.equal(calculateRepairVsSell({ cost, watch: null, upcomingReserveKopecks: 0 }), null);
  assert.equal(calculateRepairVsSell({ cost, watch: watch([]), upcomingReserveKopecks: 0 }), null);
  assert.equal(calculateRepairVsSell({ cost, watch: watch([["2026-01", 0]]), upcomingReserveKopecks: 0 }), null);
});
