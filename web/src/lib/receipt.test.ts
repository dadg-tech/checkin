import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDraft } from "./draft.ts";
import { receiptExpenses, receiptRow, receiptTotals } from "./receipt.ts";

const draft = { ...createEmptyDraft("fuel", "2026-11-15", "photo"), odometerInput: "84 200" };
const fuel = receiptRow({ name: "АИ-95", amountKopecks: 249087, litersMl: 39450, category: "fuel" });
const coffee = receiptRow({ name: "Кофе", amountKopecks: 17050, personal: true });
const washer = receiptRow({ name: "Омывайка", amountKopecks: 32563, category: "other" });

test("a mixed receipt keeps personal purchases out of both money and comments", () => {
  const rows = [washer, coffee, fuel];
  assert.deepEqual(receiptTotals(rows, 298700), { included: 281650, excluded: 17050, difference: 0 });
  const result = receiptExpenses(rows, draft);
  assert.ok(result.ok);
  assert.deepEqual(result.body.items, [
    { amountKopecks: 32563, category: "other", comment: "Омывайка", liters: null, odometerKm: null, source: "photo", date: draft.date },
    { amountKopecks: 249087, category: "fuel", comment: "АИ-95", liters: 39.45, odometerKm: 84200, source: "photo", date: draft.date, isFullTank: true, missedPrevious: false },
  ]);
});

test("unknown or personal rows need deliberate inclusion, empty selections cannot be saved", () => {
  const unknown = receiptRow({ name: "X", amountKopecks: 15020 });
  assert.equal(receiptExpenses([coffee, unknown], draft).ok, false);
  assert.deepEqual(receiptTotals([unknown, coffee], null), { included: 0, excluded: 32070, difference: null });
  const edited = { ...unknown, included: true, category: "wash" as const, amountInput: "120,19" };
  const result = receiptExpenses([coffee, edited], draft);
  assert.ok(result.ok);
  assert.equal(result.body.items[0]?.category, "wash");
  assert.equal(result.body.items[0]?.amountKopecks, 12019);
  assert.equal(result.body.items[0]?.odometerKm, 84200);
  assert.equal(receiptTotals([coffee, edited], 32070).difference, 3001);
});

test("invalid selected amounts or liters reject the whole draft, changing category drops fuel data", () => {
  assert.equal(receiptExpenses([washer, { ...fuel, amountInput: "0.001" }], draft).ok, false);
  assert.equal(receiptExpenses([washer, { ...fuel, litersInput: "-1" }], draft).ok, false);
  const changed = receiptExpenses([{ ...fuel, category: "other" }], draft);
  assert.ok(changed.ok);
  assert.equal(changed.body.items[0]?.liters, null);
  assert.equal(receiptTotals([fuel], 249000).difference, -87);
});
