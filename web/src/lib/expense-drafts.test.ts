import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createEmptyDraft, generateIdempotencyKey } from "./draft.ts";
import {
  DRAFT_TTL, draftConsent, draftFields, hasDraftInput, loadExpenseDrafts, removeExpenseDraft,
  restoreFields, saveExpenseDraft, setDraftConsent, type StoredExpenseDraft,
} from "./expense-drafts.ts";

const scope = { userId: 7, carId: 12 };

function storage(t: TestContext) {
  const values = new Map<string, string>();
  const localStorage = {
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: Object.assign(new EventTarget(), { localStorage }),
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  return localStorage;
}

function purchase(): StoredExpenseDraft {
  return {
    version: 1, ...scope, idempotencyKey: generateIdempotencyKey(), initialCategory: "fuel", updatedAt: Date.now(),
    templateId: null, status: "editing",
    fields: draftFields({ ...createEmptyDraft(), amountInput: "2 520", litersInput: "40,", odometerInput: "84 720" }),
  };
}

test("only structured changes count, and a free-form note cannot become a fuel type", () => {
  const wash = createEmptyDraft("wash");
  const fuel = createEmptyDraft();
  assert.equal(hasDraftInput(wash, wash), false);
  assert.equal(hasDraftInput({ ...fuel, comment: "АИ-95, карта 4321" }), false);
  assert.equal(hasDraftInput({ ...fuel, missedPrevious: true }), true);
  assert.equal(hasDraftInput({ ...fuel, category: "parking" }), true);
  assert.equal(hasDraftInput({ ...fuel, date: "2025-02-01" }), true);
  const fields = draftFields({ ...fuel, comment: "АИ-95, карта 4321" });
  assert.equal(fields.fuelType, null);
  assert.doesNotMatch(JSON.stringify(fields), /comment|4321/);
  assert.equal(draftFields({ ...fuel, comment: "АИ-95" }).fuelType, "АИ-95");
  assert.deepEqual(draftFields({ ...wash, litersInput: "99", isFullTank: false }), draftFields(wash));
});

test("persisted drafts round-trip the scanned receipt fiscal key", t => {
  storage(t);
  setDraftConsent(scope.userId, true);
  const key = "9960440300123456:12345:987654321";
  const draft = { ...createEmptyDraft(), amountInput: "1 234,56", source: "qr" as const, ofdFiscalKey: key };
  const entry = { ...purchase(), fields: draftFields(draft) };
  assert.equal(entry.fields.ofdFiscalKey, key);
  const saved = saveExpenseDraft(entry);
  assert.ok(saved);
  assert.equal(saved.fields.ofdFiscalKey, key);
  const restored = restoreFields(saved);
  assert.equal(restored.ofdFiscalKey, key);
  assert.equal(restored.source, "qr");
});

test("consent and clearing cover one account across cars, including a shared car", t => {
  storage(t);
  const first = purchase();
  const second = { ...purchase(), carId: 13 };
  const editor = { ...purchase(), userId: 71 };
  assert.equal(saveExpenseDraft(first), null);
  assert.equal(draftConsent(first.userId), false);
  setDraftConsent(first.userId, true);
  assert.ok(saveExpenseDraft(first));
  assert.ok(saveExpenseDraft(second));
  assert.equal(saveExpenseDraft(editor), null);
  setDraftConsent(editor.userId, true);
  assert.ok(saveExpenseDraft(editor));
  assert.deepEqual(loadExpenseDrafts(scope), [first]);
  assert.deepEqual(loadExpenseDrafts(editor), [editor]);
  assert.deepEqual(loadExpenseDrafts(second), [second]);
  setDraftConsent(first.userId, false);
  setDraftConsent(first.userId, true);
  assert.deepEqual(loadExpenseDrafts(scope), []);
  assert.deepEqual(loadExpenseDrafts(second), []);
  assert.deepEqual(loadExpenseDrafts(editor), [editor]);
});

test("a stale timer cannot overwrite an in-flight request or resurrect a removed draft", t => {
  storage(t);
  setDraftConsent(scope.userId, true);
  const saved = saveExpenseDraft(purchase())!;
  const changed = { ...saved, fields: { ...saved.fields, litersInput: "40" } };
  const updated = saveExpenseDraft(changed, saved)!;
  assert.equal(restoreFields(updated).litersInput, "40");
  const sending = saveExpenseDraft({ ...updated, status: "retry" }, updated)!;
  assert.equal(saveExpenseDraft(changed, updated), null);
  assert.deepEqual(loadExpenseDrafts(scope), [sending]);
  removeExpenseDraft(sending);
  assert.equal(saveExpenseDraft(changed, updated), null);
  assert.deepEqual(loadExpenseDrafts(scope), []);
});

test("reads remove expired, malformed, mismatched and unsafe entries", t => {
  const local = storage(t);
  setDraftConsent(scope.userId, true);
  const entry = saveExpenseDraft(purchase())!;
  const key = local.key(1)!;
  for (const raw of [
    "{", "null", ...[
      { version: 2 }, { carId: 100 }, { userId: 71 }, { idempotencyKey: generateIdempotencyKey() },
      { updatedAt: Date.now() - DRAFT_TTL }, { updatedAt: Date.now() + DRAFT_TTL }, { updatedAt: "yesterday" },
      { status: "retry" }, { templateId: -1 }, { token: "secret" },
      ...[{ amountInput: "abc" }, { date: "2026-02-30" }, { isFullTank: 0 }, { comment: "private" },
        { category: "bad" }, { source: "?" }, { fuelType: "private" }, { litersInput: "9".repeat(1000) },
      ].map(fields => ({ fields: { ...entry.fields, ...fields } })),
    ].map(patch => JSON.stringify({ ...entry, ...patch })),
  ]) {
    local.setItem(key, raw);
    assert.deepEqual(loadExpenseDrafts(scope), []);
    assert.equal(local.getItem(key), null);
  }
});

test("a storage quota failure does not throw or overwrite another purchase", t => {
  const local = storage(t);
  setDraftConsent(scope.userId, true);
  const entry = saveExpenseDraft(purchase());
  t.mock.method(local, "setItem", () => { throw new DOMException("Full", "QuotaExceededError"); });
  assert.equal(saveExpenseDraft(purchase()), null);
  assert.deepEqual(loadExpenseDrafts(scope), [entry]);
});

test("recovery preserves the historical conversion and never changes the ledger currency", t => {
  storage(t);
  setDraftConsent(scope.userId, true);
  const exchange = { currency: "RUB", amountMinor: 12345, rateMicros: 10000 };
  const fields = draftFields({ ...createEmptyDraft(), amountInput: "1.23", exchange });
  const entry = { ...purchase(), fields, currency: "EUR", status: "retry" as const };
  assert.ok(saveExpenseDraft(entry));
  assert.deepEqual(loadExpenseDrafts(scope), []);
  const [saved] = loadExpenseDrafts({ ...scope, currency: "EUR" });
  assert.ok(saved);
  assert.deepEqual(restoreFields(saved).exchange, exchange);
});
