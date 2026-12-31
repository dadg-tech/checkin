import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  clearWorkshopDrafts,
  normalizeVisitSelection,
  readWorkshopDraft,
  readWorkshopFile,
  workshopDraftKey,
  writeWorkshopDraft,
  type VisitDraftSelection,
} from "./visit-draft.ts";

function storage(t: TestContext) {
  const values = new Map<string, string>();
  const sessionStorage = {
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { sessionStorage },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  return sessionStorage;
}

test("legacy visit drafts without selection fields stay readable", (t) => {
  const storageMock = storage(t);
  const key = workshopDraftKey({ userId: 7, carId: 12, currency: "RUB" }, "visit");
  const legacy = { key: "draft-1", symptoms: "Стук", questions: "", revisions: [] };
  storageMock.setItem(key, JSON.stringify(legacy));
  const stored = readWorkshopDraft<typeof legacy>(key);
  assert.deepEqual(stored, legacy);
  assert.deepEqual(normalizeVisitSelection(stored as unknown as VisitDraftSelection), {
    selectedSymptomIds: [], selectedTaskIds: [],
  });
});

test("visit selection persists and drops malformed or duplicate IDs", (t) => {
  storage(t);
  const key = workshopDraftKey({ userId: 7, carId: 12, currency: "RUB" }, "visit");
  const draft = {
    key: "draft-2", symptoms: "", questions: "", revisions: [],
    selectedSymptomIds: [3, 3, 0, -1, "5", 2.5, 9],
    selectedTaskIds: [4, 4, null, 7],
  };
  assert.equal(writeWorkshopDraft(key, draft), true);
  const restored = readWorkshopDraft<typeof draft>(key)!;
  assert.deepEqual(normalizeVisitSelection(restored as unknown as VisitDraftSelection), {
    selectedSymptomIds: [3, 9],
    selectedTaskIds: [4, 7],
  });
});

test("work order drafts are private to one payment, account, vehicle and currency", (t) => {
  storage(t);
  const scope = { userId: 7, carId: 12, currency: "RUB" };
  const key = workshopDraftKey(scope, "order:23");
  const value = { text: "Oil", key: "same-order" };
  assert.equal(writeWorkshopDraft(key, value), true);
  assert.deepEqual(readWorkshopDraft(key), value);
  assert.equal(readWorkshopDraft(workshopDraftKey(scope, "order:24")), undefined);
  for (const other of [{ userId: 8 }, { carId: 13 }, { currency: "USD" }]) {
    assert.equal(readWorkshopDraft(workshopDraftKey({ ...scope, ...other }, "order:23")), undefined);
  }
  clearWorkshopDrafts(scope.userId);
  assert.equal(readWorkshopDraft(key), undefined);
});

test("a workshop file stays in memory only for its draft, vehicle and account", (t) => {
  const stored = storage(t);
  const scope = { userId: 7, carId: 12, currency: "RUB" };
  const key = workshopDraftKey(scope, "estimate");
  const file = new File(["file contents"], "estimate.pdf");
  const draft = { text: "Фильтр 2400", hasFile: true };
  assert.equal(writeWorkshopDraft(key, draft, file), true);
  assert.equal(stored.getItem(key), JSON.stringify(draft));
  assert.equal(readWorkshopFile(key), file);
  assert.equal(readWorkshopFile(workshopDraftKey({ ...scope, carId: 13 }, "estimate")), undefined);
  assert.equal(readWorkshopFile(workshopDraftKey({ ...scope, currency: "USD" }, "estimate")), undefined);
  clearWorkshopDrafts(8);
  assert.equal(readWorkshopFile(key), file);
  writeWorkshopDraft(key, undefined);
  assert.equal(readWorkshopFile(key), undefined);
  writeWorkshopDraft(key, draft, file);
  clearWorkshopDrafts(7);
  assert.equal(readWorkshopFile(key), undefined);
  assert.equal(stored.getItem(key), null);
});
