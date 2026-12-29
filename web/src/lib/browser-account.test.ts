import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clearBrowserAccount, clearLegacyBrowserAccounts } from "./browser-account.ts";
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

test("clearBrowserAccount and clearLegacyBrowserAccounts clear user-scoped voice consent", () => {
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
    assert.equal(hasVoiceConsent(11, "provider-a"), true);
    assert.equal(hasVoiceConsent(22, "provider-a"), true);

    clearBrowserAccount(11);
    assert.equal(hasVoiceConsent(11, "provider-a"), false);
    assert.equal(hasVoiceConsent(22, "provider-a"), true);

    rememberVoiceConsent(33, "provider-b");
    clearLegacyBrowserAccounts(22);
    assert.equal(hasVoiceConsent(22, "provider-a"), true);
    assert.equal(hasVoiceConsent(33, "provider-b"), false);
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
