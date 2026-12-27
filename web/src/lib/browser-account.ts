import { budgetSnapshotPrefix, clearBudgetSnapshotsForUser } from "./forecast-accuracy.ts";
import { CHEAT_SHEET_CACHE_PREFIX, clearOfflineCheatSheetsForUser } from "./cheat-sheet-cache.ts";
import { clearDeferredParking } from "./deferred-parking.ts";
import { expenseDraftKeyPrefix, expenseDraftPreferencePrefix, setDraftConsent } from "./expense-drafts.ts";
import { forgetRememberedCar, rememberedCarPrefix } from "./garage-link.ts";
import { SAVED_PLACES_STORAGE_PREFIX, clearSavedPlacesForUser } from "./saved-places.ts";
import { clearWorkshopDrafts, workshopDraftPrefix } from "./visit-draft.ts";

export const browserAccountKey = "checkin:browser-account";
const accountStores = ["localStorage", "sessionStorage"] as const;
const accountDataPrefixes = [
  budgetSnapshotPrefix,
  expenseDraftKeyPrefix,
  expenseDraftPreferencePrefix,
  rememberedCarPrefix,
  CHEAT_SHEET_CACHE_PREFIX,
  SAVED_PLACES_STORAGE_PREFIX,
  workshopDraftPrefix,
];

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
  clearBudgetSnapshotsForUser(userId);
  setDraftConsent(userId, false);
  forgetRememberedCar(userId);
  clearDeferredParking(userId);
  clearOfflineCheatSheetsForUser(userId);
  clearSavedPlacesForUser(userId);
  clearWorkshopDrafts(userId);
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
