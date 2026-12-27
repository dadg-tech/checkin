import type { PlatformPort } from "../domain/ports/platform.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const mediaStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone =
    typeof navigator !== "undefined" &&
    "standalone" in navigator &&
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return mediaStandalone || iosStandalone;
}

export const browserPlatform: PlatformPort = {
  getRuntimeMode() {
    if (isTelegramMiniApp()) return "telegram";
    return isStandaloneMode() ? "pwa" : "browser";
  },
};
