import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  normalizeVisitSelection,
  readWorkshopDraft,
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
