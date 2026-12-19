import {
  getTelegramWebApp,
  isTelegramMiniApp,
  syncTelegramChromeColors,
} from "./telegram.ts";

export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "checkin_theme_pref";

export function loadThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw;
    }
  } catch {
    // Ignore storage access errors in private contexts
  }
  // Graphite is the first-run appearance. Only an explicit "system" choice
  // follows the host, including Telegram's independent colour scheme.
  return "dark";
}

export function saveThemePreference(pref: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage access errors
  }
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

export function applyThemePreference(pref: ThemePreference): void {
  const root = document.documentElement;
  const tgScheme = isTelegramMiniApp() ? getTelegramWebApp()?.colorScheme : undefined;

  const isDark = resolveDarkTheme(pref);
  root.setAttribute("data-theme", isDark ? "dark" : "light");
  const color = isDark ? "#080A0F" : "#F2F4F8";
  const metas = document.querySelectorAll('meta[name="theme-color"]');

  if (pref === "system" && !tgScheme) {
    metas.forEach((meta) => {
      const media = meta.getAttribute("media");
      if (media?.includes("dark")) meta.setAttribute("content", "#080A0F");
      if (media?.includes("light")) meta.setAttribute("content", "#F2F4F8");
    });
  } else {
    metas.forEach((meta) => {
      meta.setAttribute("content", color);
    });
  }

  syncTelegramChromeColors(isDark);
}
