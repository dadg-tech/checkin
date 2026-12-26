import { flushSync } from "react-dom";
import { prefersReducedMotion } from "./motion.ts";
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

export function switchThemeAnimated(button: HTMLElement, change: () => void) {
  const root = document.documentElement;
  if (!document.startViewTransition || prefersReducedMotion() || root.hasAttribute("data-garage-vt")) {
    change();
    return;
  }
  const rect = button.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.dataset.themeVt = "";
  const transition = document.startViewTransition(() => flushSync(change));
  void transition.ready.then(() => {
    root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 520, easing: "cubic-bezier(.22,1,.36,1)", pseudoElement: "::view-transition-new(root)" });
  }).catch(() => transition.skipTransition());
  void transition.finished.finally(() => delete root.dataset.themeVt);
}
