import { useSyncExternalStore } from "react";
import { browserStorage } from "../infrastructure/browserStorage.ts";
import {
  getTelegramWebApp,
  isTelegramMiniApp,
  subscribeTelegramTheme,
  syncTelegramChromeColors,
} from "./telegram.ts";

export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "checkin_theme_pref";

export function loadThemePreference(): ThemePreference {
  const raw = browserStorage.getItem(STORAGE_KEY);
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "light";
}

export function saveThemePreference(pref: ThemePreference): void {
  browserStorage.setItem(STORAGE_KEY, pref);
}

function resolveDarkTheme(pref: ThemePreference): boolean {
  if (pref === "dark") {
    return true;
  }
  if (pref === "light") {
    return false;
  }
  if (isTelegramMiniApp()) {
    const tgScheme = getTelegramWebApp()?.colorScheme;
    if (tgScheme === "dark") {
      return true;
    }
    if (tgScheme === "light") {
      return false;
    }
  }
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export function chromeColors() {
  const style = getComputedStyle(document.documentElement);
  function hex(token: string) {
    const value = style.getPropertyValue(token).trim().toUpperCase();
    return value.length === 4 ? value.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3") : value;
  }
  return { light: hex("--n-0"), dark: hex("--n-1000") };
}

export function applyThemePreference(pref: ThemePreference): void {
  const root = document.documentElement;
  const tgScheme = isTelegramMiniApp() ? getTelegramWebApp()?.colorScheme : undefined;

  const isDark = resolveDarkTheme(pref);
  root.setAttribute("data-theme", isDark ? "dark" : "light");
  const { light, dark } = chromeColors();
  const color = isDark ? dark : light;
  const metas = document.querySelectorAll('meta[name="theme-color"]');

  if (pref === "system" && !tgScheme) {
    metas.forEach((meta) => {
      const media = meta.getAttribute("media");
      if (media?.includes("dark")) meta.setAttribute("content", dark);
      if (media?.includes("light")) meta.setAttribute("content", light);
    });
  } else {
    metas.forEach((meta) => {
      meta.setAttribute("content", color);
    });
  }

  syncTelegramChromeColors(color);
}

function readSystemDark(): boolean {
  return resolveDarkTheme("system");
}

function subscribeSystemTheme(onChange: () => void): () => void {
  const unsubscribeTgTheme = subscribeTelegramTheme(onChange);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return unsubscribeTgTheme;
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", onChange);
  return () => {
    mq.removeEventListener("change", onChange);
    unsubscribeTgTheme();
  };
}

const noopSubscribe = () => () => {};
const getFalse = () => false;

export function useResolvedTheme(themePref: ThemePreference): "light" | "dark" {
  const systemDark = useSyncExternalStore(
    themePref === "system" ? subscribeSystemTheme : noopSubscribe,
    themePref === "system" ? readSystemDark : getFalse,
    getFalse,
  );
  if (themePref === "dark") return "dark";
  if (themePref === "light") return "light";
  return systemDark ? "dark" : "light";
}
