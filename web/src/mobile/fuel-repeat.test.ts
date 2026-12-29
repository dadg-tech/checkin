import assert from "node:assert/strict";
import test from "node:test";
import type { Expense } from "@shared/types";
import { findLastFuelExpense, fuelRepeatPrefill } from "./fuel-repeat.ts";

function expense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 1,
    date: "2026-04-01",
    category: "fuel",
    amountKopecks: 450_000,
    liters: 45,
    odometerKm: 84_000,
    isFullTank: true,
    missedPrevious: false,
    comment: "Лукойл, АИ-95",
    source: "manual",
    attachmentCount: 0,
    createdAt: "2026-04-01T10:00:00Z",
    updatedAt: "2026-04-01T10:00:00Z",
    ...overrides,
  };
}

test("findLastFuelExpense picks the most recent matching non-refund ruble refuel", () => {
  const recent = [
    expense({ id: 1, category: "wash" }),
    expense({ id: 2, isRefund: true }),
    expense({ id: 3, refundOfExpenseId: 99 }),
    expense({ id: 4, amountKopecks: 0 }),
    expense({ id: 5, ledgerCurrency: "USD" }),
    expense({ id: 6, comment: "Лукойл, АИ-95" }),
    expense({ id: 7, comment: "Earlier" }),
  ];
  assert.equal(findLastFuelExpense(recent, "RUB")?.id, 6);
  assert.equal(findLastFuelExpense([expense({ id: 8, ledgerCurrency: "RUB" })], "USD"), undefined);
  assert.equal(findLastFuelExpense([expense({ id: 8, ledgerCurrency: undefined })], "USD")?.id, 8);
  assert.equal(findLastFuelExpense([expense({ id: 8, ledgerCurrency: undefined })], "RUB")?.id, 8);
  assert.equal(findLastFuelExpense([], "RUB"), undefined);
});

test("fuelRepeatPrefill preserves station/comment and computes price per liter", () => {
  const prefill = fuelRepeatPrefill(expense({ amountKopecks: 450_000, liters: 45, comment: "Лукойл, АИ-95" }));
  assert.equal(prefill.amountInput, "4500");
  assert.equal(prefill.litersInput, "45");
  assert.equal(prefill.comment, "Лукойл, АИ-95");
  assert.equal(prefill.pricePerLiterKopecks, 10_000);
});

test("fuelRepeatPrefill handles missing or zero liters", () => {
  assert.deepEqual(fuelRepeatPrefill(expense({ liters: null, amountKopecks: 250_000 })), {
    amountInput: "2500",
    litersInput: "",
    comment: "Лукойл, АИ-95",
    pricePerLiterKopecks: null,
  });
  assert.equal(fuelRepeatPrefill(expense({ liters: 0 })).pricePerLiterKopecks, null);
});
