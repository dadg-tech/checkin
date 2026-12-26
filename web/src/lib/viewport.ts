import { getTelegramWebApp, isTelegramMiniApp, type TelegramWebApp } from "./telegram.ts";

interface ViewportInput {
  innerHeight: number;
  visualHeight: number | null;
  visualOffsetTop: number;
  visualScale: number;
  telegramViewportHeight: number | null;
  telegramStableHeight?: number | null;
  baselineHeight: number;
  inputFocused?: boolean;
}

interface ViewportState {
  heightPx: number;
  offsetTopPx: number;
  keyboardOpen: boolean;
}

const KEYBOARD_FOCUSED_DROP_PX = 100;
const ZOOM_SCALE_EPSILON = 0.05;
const SDK_SCRIPT_ID = "telegram-web-app-sdk";

function isPositiveFinite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function computeViewportState(input: ViewportInput): ViewportState {
  const safeInner = isPositiveFinite(input.innerHeight) ? input.innerHeight : 640;
  const tgHeight = isPositiveFinite(input.telegramViewportHeight)
    ? input.telegramViewportHeight
    : null;
  const isZoomed =
    typeof input.visualScale === "number" &&
    Number.isFinite(input.visualScale) &&
    Math.abs(input.visualScale - 1) > ZOOM_SCALE_EPSILON;

  if (isZoomed) {
    const zoomedHeight = tgHeight !== null ? Math.min(safeInner, tgHeight) : safeInner;
    return {
      heightPx: Math.max(1, Math.round(zoomedHeight)),
      offsetTopPx: 0,
      keyboardOpen: false,
    };
  }

  let height = isPositiveFinite(input.visualHeight) ? input.visualHeight : safeInner;
  if (tgHeight !== null) {
    height = Math.min(height, tgHeight);
  }

  const heightPx = Math.max(1, Math.round(height));
  const offsetTopPx =
    typeof input.visualOffsetTop === "number" &&
    Number.isFinite(input.visualOffsetTop) &&
    input.visualOffsetTop > 0
      ? Math.round(input.visualOffsetTop)
      : 0;

  const stableBaseline = isPositiveFinite(input.telegramStableHeight)
    ? input.telegramStableHeight
    : null;
  const rawBaseline = stableBaseline ?? (isPositiveFinite(input.baselineHeight) ? input.baselineHeight : heightPx);
  const baseline = Math.max(rawBaseline, heightPx);
  const drop = baseline - heightPx;
  // A compact Telegram sheet or browser chrome resize is not a keyboard.
  // Only a focused editable element can raise the virtual keyboard.
  const keyboardOpen = Boolean(input.inputFocused) && drop >= KEYBOARD_FOCUSED_DROP_PX;

  return {
    heightPx,
    offsetTopPx,
    keyboardOpen,
  };
}

function isEditableElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) {
    return false;
  }
  if (el instanceof HTMLTextAreaElement) {
    return true;
  }
  if (el instanceof HTMLInputElement) {
    const nonTextTypes = new Set([
      "button",
      "checkbox",
      "file",
      "hidden",
      "image",
      "radio",
      "range",
      "reset",
      "submit",
    ]);
    return !nonTextTypes.has(el.type);
  }
  return false;
}

export function bindViewportMetrics(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const root = document.documentElement;
  const baselineFor = (visualHeight: number | null) => {
    const tg = isTelegramMiniApp() ? getTelegramWebApp() : null;
    const stable = tg && isPositiveFinite(tg.viewportStableHeight) ? tg.viewportStableHeight : null;
    if (stable !== null) return stable;
    return Math.max(window.innerHeight, visualHeight ?? 0, tg?.viewportStableHeight ?? 0);
  };
  let lastWidth = window.innerWidth;
  let baselineHeight = baselineFor(window.visualViewport?.height ?? null);
  let wasKeyboardOpen = false;
  let scrollTimer: number | null = null;
  let rafId: number | null = null;

  const scheduleRevealFocused = () => {
    const active = document.activeElement;
    if (!isEditableElement(active) || !active.closest(".sheet-body, .panel-body, .compose-sheet")) {
      return;
    }
    if (scrollTimer !== null) {
      window.clearTimeout(scrollTimer);
    }
    scrollTimer = window.setTimeout(() => {
      scrollTimer = null;
      if (document.activeElement === active && active.closest(".sheet-body, .panel-body, .compose-sheet")) {
        active.scrollIntoView({ block: "nearest", behavior: "auto" });
      }
    }, 80);
  };

  const sync = () => {
    rafId = null;

    const vv = window.visualViewport;
    const tg = isTelegramMiniApp() ? getTelegramWebApp() : null;
    const tgViewportHeight =
      tg && isPositiveFinite(tg.viewportHeight) ? tg.viewportHeight : null;
    const tgStableHeight = tg && isPositiveFinite(tg.viewportStableHeight) ? tg.viewportStableHeight : null;
    const visualScale = vv?.scale ?? 1;
    const visualHeight = vv ? vv.height : null;
    const visualOffsetTop = vv ? vv.offsetTop : 0;

    // Reset baseline when orientation/window width changes.
    // In a Mini App the stable Telegram height wins over the host browser's innerHeight:
    // an unexpanded half-sheet reports viewportHeight/StableHeight around 500px while innerHeight is 844px.
    if (Math.abs(window.innerWidth - lastWidth) > 20) {
      lastWidth = window.innerWidth;
      baselineHeight = baselineFor(visualHeight);
    } else if (Math.abs(visualScale - 1) <= ZOOM_SCALE_EPSILON) {
      if (tgStableHeight !== null) {
        baselineHeight = tgStableHeight;
      } else {
        const candidateMax = Math.max(
          window.innerHeight,
          visualHeight ?? 0,
          tg?.viewportStableHeight ?? 0,
        );
        if (candidateMax > baselineHeight) {
          baselineHeight = candidateMax;
        }
      }
    }

    const inputFocused = isEditableElement(document.activeElement);

    const state = computeViewportState({
      innerHeight: window.innerHeight,
      visualHeight,
      visualOffsetTop,
      visualScale,
      telegramViewportHeight: tgViewportHeight,
      telegramStableHeight: tgStableHeight,
      baselineHeight,
      inputFocused,
    });

    root.style.setProperty("--app-height", `${state.heightPx}px`);
    root.style.setProperty("--vv-offset-top", `${state.offsetTopPx}px`);
    root.setAttribute("data-keyboard-open", state.keyboardOpen ? "true" : "false");

    if (state.keyboardOpen && !wasKeyboardOpen && inputFocused) {
      scheduleRevealFocused();
    }
    wasKeyboardOpen = state.keyboardOpen;
  };

  const requestSync = () => {
    if (rafId === null) {
      rafId = window.requestAnimationFrame(sync);
    }
  };

  const handleFocusIn = (event: FocusEvent) => {
    requestSync();
    if (event.target instanceof Element && isEditableElement(event.target)) {
      scheduleRevealFocused();
    }
  };

  const handleFocusOut = () => {
    requestSync();
  };

  const handleOrientationChange = () => {
    baselineHeight = baselineFor(window.visualViewport?.height ?? null);
    requestSync();
  };

  sync();

  window.addEventListener("resize", requestSync);
  window.addEventListener("orientationchange", handleOrientationChange);
  window.visualViewport?.addEventListener("resize", requestSync);
  window.visualViewport?.addEventListener("scroll", requestSync);
  document.addEventListener("focusin", handleFocusIn);
  document.addEventListener("focusout", handleFocusOut);

  let subscribedTg: TelegramWebApp | null = null;
  let scriptEl: HTMLScriptElement | null = null;
  let onScriptLoad: (() => void) | null = null;

  const attachTelegram = (tg: TelegramWebApp) => {
    if (subscribedTg) {
      return;
    }
    subscribedTg = tg;
    tg.onEvent?.("viewportChanged", requestSync);
    requestSync();
  };

  const existingTg = getTelegramWebApp();
  if (existingTg) {
    attachTelegram(existingTg);
  } else {
    const candidate = document.getElementById(SDK_SCRIPT_ID);
    if (candidate instanceof HTMLScriptElement) {
      scriptEl = candidate;
      onScriptLoad = () => {
        const loaded = getTelegramWebApp();
        if (loaded) {
          attachTelegram(loaded);
        }
      };
      scriptEl.addEventListener("load", onScriptLoad);
    }
  }

  return () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
    }
    if (scrollTimer !== null) {
      window.clearTimeout(scrollTimer);
    }
    window.removeEventListener("resize", requestSync);
    window.removeEventListener("orientationchange", handleOrientationChange);
    window.visualViewport?.removeEventListener("resize", requestSync);
    window.visualViewport?.removeEventListener("scroll", requestSync);
    document.removeEventListener("focusin", handleFocusIn);
    document.removeEventListener("focusout", handleFocusOut);
    subscribedTg?.offEvent?.("viewportChanged", requestSync);
    if (scriptEl && onScriptLoad) {
      scriptEl.removeEventListener("load", onScriptLoad);
    }
  };
}
