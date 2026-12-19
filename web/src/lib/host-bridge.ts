import { writeClipboard } from "./clipboard.ts";
import { getTelegramWebApp, isTelegramLaunchHash, isTelegramMiniApp, syncTelegramBackButton } from "./telegram.ts";

export function openExternalUrl(url: string): void {
  const telegram = isTelegramMiniApp() ? getTelegramWebApp() : null;
  const telegramLink = /^https:\/\/t\.me\//i.test(url);
  if (telegram) {
    try {
      if (telegramLink && telegram.openTelegramLink) {
        telegram.openTelegramLink(url);
        return;
      }
      if (!telegramLink && telegram.openLink) {
        telegram.openLink(url);
        return;
      }
    } catch {
      // Older clients may lack native link handling.
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function navigateToApp(pathWithQuery: string): void {
  const target = new URL(pathWithQuery, window.location.href);
  if (target.origin !== window.location.origin) return;
  if (!target.hash && isTelegramLaunchHash(window.location.hash)) {
    target.hash = window.location.hash;
  }
  window.location.assign(target.href);
}

export async function copyText(text: string): Promise<boolean> {
  return typeof document !== "undefined" && writeClipboard(text);
}

export function bindBackButton(onBack: () => void): () => void {
  return syncTelegramBackButton(true, onBack);
}
