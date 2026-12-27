import type { StoragePort } from "../domain/ports/storage.ts";

export const browserStorage: StoragePort = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Preferences remain in memory when storage is unavailable.
    }
  },
};
