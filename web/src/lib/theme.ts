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
  return "light";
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
  const mobile = document.querySelector<HTMLElement>(".app-viewport[data-platform]");
  const light = mobile ? mobile.dataset.route === "assistant" ? "#FFFFFF" : "#F5F5F3" : "#F2F4F8";
  const dark = mobile ? "#101113" : "#080A0F";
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

  syncTelegramChromeColors(isDark, color);
}
