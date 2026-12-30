import assert from "node:assert/strict";
import test from "node:test";
import type { Expense } from "@shared/types";
import { mayEditExpense } from "../lib/expense-permissions.ts";
import {
  batchNeedsDeleteConfirmation,
  batchRecategorizeBody,
  canInstantUndoDelete, volumeLossCount,
  isBatchSelectable,
  pruneBatchSelection,
  selectedBatchExpenses,
} from "./journal-batch-model.ts";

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
    createdBy: { id: 7, displayName: "Owner" },
    createdAt: "2026-04-01T10:00:00Z",
    updatedAt: "2026-04-01T10:00:00Z",
    ...overrides,
  };
}

const ownerCanChange = (entry: Expense) => entry.createdBy?.id === 7;

test("canInstantUndoDelete allows plain expenses and blocks irreversible ones", () => {
  assert.equal(canInstantUndoDelete(expense()), true);
  assert.equal(canInstantUndoDelete(expense({ attachmentCount: 1 })), false);
  assert.equal(canInstantUndoDelete(expense({
    links: [{ type: "payment", targetType: "service_log", targetId: 3 }],
  })), false);
  assert.equal(canInstantUndoDelete(expense({ refundOfExpenseId: 5 })), false);
  assert.equal(canInstantUndoDelete(expense({ category: "parking" })), false);
});

test("batch selection includes only recorded expenses the actor may change", () => {
  const mine = expense({ id: 1, createdBy: { id: 7, displayName: "Owner" } });
  const theirs = expense({ id: 2, createdBy: { id: 9, displayName: "Editor" } });
  const queued = { id: -1, queuedStatus: "pending", category: "wash" };
  const serviceLog = { id: 3, doneDate: "2026-04-01", createdBy: { id: 7, displayName: "Owner" } };
  const entries: object[] = [mine, theirs, queued, serviceLog];

  assert.equal(isBatchSelectable(mine, ownerCanChange), true);
  assert.equal(isBatchSelectable(theirs, ownerCanChange), false);
  assert.equal(isBatchSelectable(queued, ownerCanChange), false);
  assert.equal(isBatchSelectable(serviceLog, ownerCanChange), false);

  const selected = selectedBatchExpenses(entries, new Set([1, 2, -1, 3]), ownerCanChange);
  assert.deepEqual(selected.map(entry => entry.id), [1]);
});

test("pruneBatchSelection keeps only ids still present in the selectable list", () => {
  const pruned = pruneBatchSelection(new Set([1, 2, 3]), new Set([1, 3]));
  assert.deepEqual([...pruned], [1, 3]);
});

test("batch delete asks for confirmation when multiple or non-undoable items are involved", () => {
  const plain = expense({ id: 1 });
  const withAttachment = expense({ id: 2, attachmentCount: 1 });
  const linked = expense({ id: 3, links: [{ type: "payment", targetType: "service_log", targetId: 9 }] });
  const parking = expense({ id: 4, category: "parking" });
  assert.equal(batchNeedsDeleteConfirmation([plain]), false);
  assert.equal(batchNeedsDeleteConfirmation([withAttachment]), true);
  assert.equal(batchNeedsDeleteConfirmation([linked]), true);
  assert.equal(batchNeedsDeleteConfirmation([parking]), true);
  assert.equal(batchNeedsDeleteConfirmation([plain, expense({ id: 2 })]), true);
});

test("batchRecategorizeBody sends only the category and avoids stale unrelated fields", () => {
  const entry = expense({
    id: 4,
    category: "wash",
    ledgerCurrency: "USD",
    subcategory: "detailing",
    date: "2026-03-15",
    amountKopecks: 123_456,
    liters: null,
    odometerKm: 90_123,
    comment: "Мойка на трассе",
    tankStatus: "full",
  });
  const body = batchRecategorizeBody(entry, "parking", "RUB");
  assert.deepEqual(body, { ledgerCurrency: "USD", category: "parking" });
  assert.equal(body.subcategory, undefined);
  assert.equal(body.amountKopecks, undefined);
  assert.equal(body.comment, undefined);

  const fallbackCurrency = batchRecategorizeBody(expense({ ledgerCurrency: undefined }), "other", "RUB");
  assert.equal(fallbackCurrency.ledgerCurrency, "RUB");
  assert.equal(fallbackCurrency.category, "other");
});

test("batchRecategorizeBody clears liters when moving a fuel expense to another category", () => {
  const entry = expense({
    id: 5,
    category: "fuel",
    liters: 62.5,
    odometerKm: 85_123,
    ledgerCurrency: "KZT",
  });
  const body = batchRecategorizeBody(entry, "service", "RUB");
  assert.deepEqual(body, { ledgerCurrency: "KZT", category: "service", liters: null });

  const toFuel = batchRecategorizeBody(expense({ category: "wash", liters: null }), "fuel", "RUB");
  assert.equal(toFuel.liters, undefined);
});

test("fuel-only access requires own recorded fuel and a writable account", () => {
  const ownFuel = expense();
  const entries = [ownFuel, expense({ id: 2, createdBy: { id: 8, displayName: "Editor" } }),
    expense({ id: 3, category: "wash" }), expense({ id: 4, createdBy: undefined })];
  const canEdit = (entry: Expense) => mayEditExpense(entry, () => false, true, 7);
  assert.deepEqual(selectedBatchExpenses(entries, new Set([1, 2, 3, 4]), canEdit), [ownFuel]);
  assert.equal(mayEditExpense(ownFuel, () => false, false, 7), false);
  assert.equal(mayEditExpense(entries[2]!, () => true, false, 7), true);
});

test("only recorded volumes are lost on non-fuel transitions", () => {
  const entries = [expense(), expense({ liters: null }), expense({ liters: 40 })];
  assert.equal(volumeLossCount(entries, "wash"), 2);
  assert.equal(volumeLossCount(entries, "fuel"), 0);
});
