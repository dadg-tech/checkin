import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clearBrowserAccount, clearLegacyBrowserAccounts } from "./browser-account.ts";
import { loadExpenseRecoveries, rememberExpenseRecovery } from "./expense-recovery.ts";
import { queryKeys } from "./queries/keys.ts";
import { hasVoiceConsent, rememberVoiceConsent } from "./voice.ts";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

test("account cleanup clears scoped voice consent and pending expense recovery", () => {
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const local = createMemoryStorage();
  const session = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", {
    value: { localStorage: local, sessionStorage: session },
    configurable: true,
    writable: true,
  });
  try {
    rememberVoiceConsent(11, "provider-a");
    rememberVoiceConsent(22, "provider-a");
    const pendingSave = { idempotencyKey: "pending-save" };
    const pendingReceipt = { idempotencyKey: "pending-receipt", expenseId: 16 };
    rememberExpenseRecovery(11, 1, pendingSave);
    rememberExpenseRecovery(22, 1, pendingReceipt);
    assert.deepEqual(loadExpenseRecoveries(11, 1), [pendingSave]);
    assert.deepEqual(loadExpenseRecoveries(11, 2), []);
    assert.equal(hasVoiceConsent(11, "provider-a"), true);
    assert.equal(hasVoiceConsent(22, "provider-a"), true);

    clearBrowserAccount(11);
    assert.equal(hasVoiceConsent(11, "provider-a"), false);
    assert.equal(hasVoiceConsent(22, "provider-a"), true);
    assert.deepEqual(loadExpenseRecoveries(11, 1), []);
    assert.deepEqual(loadExpenseRecoveries(22, 1), [pendingReceipt]);

    rememberVoiceConsent(33, "provider-b");
    rememberExpenseRecovery(33, 1, pendingSave);
    clearLegacyBrowserAccounts(22);
    assert.equal(hasVoiceConsent(22, "provider-a"), true);
    assert.equal(hasVoiceConsent(33, "provider-b"), false);
    assert.deepEqual(loadExpenseRecoveries(22, 1), [pendingReceipt]);
    assert.deepEqual(loadExpenseRecoveries(33, 1), []);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
    }
    if (prevLocalStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", { value: prevLocalStorage, configurable: true, writable: true });
    }
  }
});

test("assistant status uses one canonical query key across hooks", () => {
  assert.deepEqual(queryKeys.assistantStatus, ["assistantStatus"]);
  const assistantSource = readFileSync(new URL("../components/ownership/Assistant.tsx", import.meta.url), "utf8");
  assert.equal(assistantSource.includes("assistant-status"), false);
  assert.equal(assistantSource.includes("useAssistantStatusQuery"), true);
});
