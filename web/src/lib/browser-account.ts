import { budgetSnapshotPrefix, clearBudgetSnapshotsForUser } from "./forecast-accuracy.ts";
import { CHEAT_SHEET_CACHE_PREFIX, clearOfflineCheatSheetsForUser } from "./cheat-sheet-cache.ts";
import { clearDeferredParking } from "./deferred-parking.ts";
import { expenseDraftKeyPrefix, expenseDraftPreferencePrefix, setDraftConsent } from "./expense-drafts.ts";
import { clearExpenseRecoveries, expenseRecoveryPrefix } from "./expense-recovery.ts";
import { forgetRememberedCar, rememberedCarPrefix } from "./garage-link.ts";
import { SAVED_PLACES_STORAGE_PREFIX, clearSavedPlacesForUser } from "./saved-places.ts";
import { clearWorkshopDrafts, workshopDraftPrefix } from "./visit-draft.ts";
import { VOICE_CONSENT_PREFIX, clearVoiceConsentForUser } from "./voice.ts";

export const browserAccountKey = "checkin:browser-account";
const accountStores = ["localStorage", "sessionStorage"] as const;
const accountDataPrefixes = [
  budgetSnapshotPrefix,
  expenseDraftKeyPrefix,
  expenseDraftPreferencePrefix,
  expenseRecoveryPrefix,
  rememberedCarPrefix,
  CHEAT_SHEET_CACHE_PREFIX,
  SAVED_PLACES_STORAGE_PREFIX,
  workshopDraftPrefix,
  VOICE_CONSENT_PREFIX,
];

export type InboundUndoEntry = {
  draftId: number;
  confirmationId: string;
  expenseId: number;
  created: boolean;
  label: string;
  expiresAt: number;
};

// Keep Undo tokens in memory across page navigation within this account and car.
function createInboundUndoStore() {
  let entries: InboundUndoEntry[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  const listeners = new Set<() => void>();

  function update(next: InboundUndoEntry[]) {
    const now = Date.now();
    entries = next.filter(entry => entry.expiresAt > now);
    clearTimeout(timer);
    if (entries.length) {
      timer = setTimeout(() => update(entries), Math.min(...entries.map(entry => entry.expiresAt)) - now);
    }
    listeners.forEach(listener => listener());
  }

  return {
    snapshot: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    add(added: InboundUndoEntry[]) {
      if (cleared || !added.length) return;
      update([...entries.filter(entry => !added.some(item => item.draftId === entry.draftId)), ...added]);
    },
    remove(confirmationId: string) {
      if (!cleared) update(entries.filter(entry => entry.confirmationId !== confirmationId));
    },
    clear() {
      cleared = true;
      update([]);
    },
  };
}

const inboundUndoStores = new Map<string, ReturnType<typeof createInboundUndoStore>>();

export function inboundUndoStore(userId: number, carId: number) {
  const key = `${userId}:${carId}`;
  let store = inboundUndoStores.get(key);
  if (!store) {
    store = createInboundUndoStore();
    inboundUndoStores.set(key, store);
  }
  return store;
}

export function loadBrowserAccounts(): number[] {
  const accounts = new Set<number>();
  for (const name of accountStores) {
    try {
      const id = Number(window[name].getItem(browserAccountKey));
      if (Number.isSafeInteger(id) && id > 0) accounts.add(id);
    } catch {
      // The tab and origin can have different storage permissions.
    }
  }
  return Array.from(accounts);
}

/** Another tab can switch the shared session before this one refreshes. */
export function isCurrentBrowserAccount(userId: number): boolean {
  try {
    return window.localStorage.getItem(browserAccountKey) === String(userId);
  } catch {
    return true;
  }
}

export function rememberBrowserAccount(userId: number | null) {
  for (const name of accountStores) {
    try {
      const storage = window[name];
      if (userId === null) storage.removeItem(browserAccountKey);
      else storage.setItem(browserAccountKey, String(userId));
    } catch {
      // Account changes in the open page still work without storage.
    }
  }
}

export function clearBrowserAccount(userId: number) {
  for (const [key, store] of inboundUndoStores) {
    if (!key.startsWith(`${userId}:`)) continue;
    inboundUndoStores.delete(key);
    store.clear();
  }
  clearBudgetSnapshotsForUser(userId);
  setDraftConsent(userId, false);
  clearExpenseRecoveries(userId);
  forgetRememberedCar(userId);
  clearDeferredParking(userId);
  clearOfflineCheatSheetsForUser(userId);
  clearSavedPlacesForUser(userId);
  clearWorkshopDrafts(userId);
  clearVoiceConsentForUser(userId);
}

export function clearLegacyBrowserAccounts(activeId: number | null) {
  const inactive = new Set<number>();
  for (const name of accountStores) {
    try {
      const storage = window[name];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (!key) continue;
        const prefix = accountDataPrefixes.find(value => key.startsWith(value));
        if (!prefix) continue;
        const id = Number(key.slice(prefix.length).split(":", 1)[0]);
        if (Number.isSafeInteger(id) && id > 0 && id !== activeId) inactive.add(id);
      }
    } catch {
      continue;
    }
  }
  for (const id of inactive) clearBrowserAccount(id);
}
