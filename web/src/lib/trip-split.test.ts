import assert from "node:assert/strict";
import test from "node:test";
import type { TripSplitReport } from "@shared/types";
import { settleTrip, settlementText, withoutParticipant } from "./trip-split.ts";

const trip: TripSplitReport = {
  revision: "v1",
  participants: ["Миша", "Даша", "Игорь"],
  expenses: [10000, 5401, 7700].map((amountKopecks, i) => ({
    id: i + 1, date: "2026-03-05", category: "parking", comment: "Личный комментарий", amountKopecks,
  })),
  payments: [
    { expenseId: 1, payer: 1, shares: [3, 2, 1] },
    { expenseId: 2, payer: 2, shares: [1, 3] },
  ],
};

test("mixed payers, unequal groups and deterministic remainder in kopecks", () => {
  const result = settleTrip(trip)!;
  assert.equal(result.total, 15401);
  assert.deepEqual(result.people, [
    { name: "Миша", paid: 10000, share: 6035 },
    { name: "Даша", paid: 5401, share: 3333 },
    { name: "Игорь", paid: 0, share: 6033 },
  ]);
  assert.deepEqual(result.transfers, [
    { from: "Игорь", to: "Миша", amount: 3965 },
    { from: "Игорь", to: "Даша", amount: 2068 },
  ]);
  const text = settlementText("Суздаль", result);
  assert.match(text, /Игорь → Миша · 39,65\s₽/);
  assert.doesNotMatch(text, /Личный комментарий/);
});

test("a standalone refund splits signed kopecks and reverses the transfer", () => {
  const expense = { ...trip.expenses[0]!, amountKopecks: -101 };
  const result = settleTrip({
    ...trip,
    participants: ["Миша", "Даша"],
    expenses: [expense],
    payments: [{ expenseId: expense.id, payer: 1, shares: [2, 1] }],
  })!;
  assert.equal(result.total, -101);
  assert.deepEqual(result.people, [
    { name: "Миша", paid: -101, share: -51 },
    { name: "Даша", paid: 0, share: -50 },
  ]);
  assert.deepEqual(result.transfers, [{ from: "Миша", to: "Даша", amount: 50 }]);
  assert.match(settlementText("Суздаль", result), /−1,01\s₽/);
});

test("dropping a guest removes their payments and reindexes the others", () => {
  assert.deepEqual(withoutParticipant(trip.payments, 1), [{ expenseId: 2, payer: 1, shares: [2] }]);
  assert.deepEqual(withoutParticipant(trip.payments, 3), [
    { expenseId: 1, payer: 1, shares: [2, 1] },
    { expenseId: 2, payer: 2, shares: [1] },
  ]);
  assert.deepEqual(withoutParticipant([{ expenseId: 1, payer: 2, shares: [1] }], 1), []);
});

test("one kopeck stays indivisible, journal corrections recalculate, removed entries disappear", () => {
  const expense = { ...trip.expenses[0]!, amountKopecks: 1 };
  const tiny = settleTrip({ ...trip, expenses: [expense] })!;
  assert.equal(tiny.total, 1);
  assert.deepEqual(tiny.transfers, []);
  assert.deepEqual(tiny.people.map((p) => p.share), [1, 0, 0]);
  assert.equal(settleTrip({ ...trip, payments: [] })!.total, 0);
});
