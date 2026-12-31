import assert from "node:assert/strict";
import test from "node:test";
import { retrofitTotals } from "./retrofits.ts";

test("Готовность и плановые цены не добавляют расходов, неизвестные цены видны", () => {
  const items = [{ plannedKopecks: 245099, done: true }, { plannedKopecks: null, done: false }];
  assert.deepEqual(retrofitTotals(items, [], null), {
    spent: 0, remaining: null, planned: 245099, unpriced: 1, done: 1,
  });
  const expenses = [{ amountKopecks: 200099 }, { amountKopecks: 45002 }];
  assert.deepEqual(retrofitTotals(items, expenses, 245100), {
    spent: 245101, remaining: -1, planned: 245099, unpriced: 1, done: 1,
  });
});

test("Максимальный план и 100 обычных платежей складываются без потери копеек", () => {
  const items = Array.from({ length: 50 }, () => ({ plannedKopecks: 10_000_000_000, done: false }));
  const expenses = Array.from({ length: 100 }, () => ({ amountKopecks: 9_999_999_999 }));
  const totals = retrofitTotals(items, expenses, 1);
  assert.equal(totals.planned, 500_000_000_000);
  assert.equal(totals.remaining, -999_999_999_899);
});

test("Сумма за пределами точности клиента не даёт ложный остаток", () => {
  const totals = retrofitTotals([], [{ amountKopecks: Number.MAX_SAFE_INTEGER }, { amountKopecks: 2 }], 100);
  assert.equal(totals.spent, null);
  assert.equal(totals.remaining, null);
});

test("linked refunds reduce retrofit spending and restore the budget, including a refund-only project", () => {
  const payment = { amountKopecks: 50_000 };
  const refund = { amountKopecks: 12_345, refundOfExpenseId: 4 };
  const totals = retrofitTotals([], [payment, refund], 60_000);
  assert.equal(totals.spent, 37_655);
  assert.equal(totals.remaining, 22_345);
  assert.equal(retrofitTotals([], [{ amountKopecks: 12_345, isRefund: true }], 0).spent, -12_345);
});
