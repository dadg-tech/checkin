interface SafeAreaInset {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

type TelegramEventType =
  | "activated"
  | "deactivated"
  | "themeChanged"
  | "viewportChanged"
  | "safeAreaChanged"
  | "contentSafeAreaChanged";

interface TelegramBackButton {
  isVisible?: boolean;
  show: () => void;
  hide: () => void;
  onClick: (callback: () => void) => void;
  offClick: (callback: () => void) => void;
}

export interface TelegramWebApp {
  initData: string;
  version: string;
  initDataUnsafe?: { start_param?: string; user?: { id?: number } };
  platform: string;
  colorScheme?: "light" | "dark";
  viewportHeight?: number;
  viewportStableHeight?: number;
  isExpanded?: boolean;
  safeAreaInset?: Partial<SafeAreaInset>;
  contentSafeAreaInset?: Partial<SafeAreaInset>;
  ready: () => void;
  expand: () => void;
  openLink?: (url: string) => void;
  openTelegramLink?: (url: string) => void;
  setHeaderColor?: (color: string) => void;
  setBottomBarColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  isVersionAtLeast?: (version: string) => boolean;
  showScanQrPopup?: (
    params: { text?: string },
    callback: (text: string | null) => boolean,
  ) => void;
  HapticFeedback?: {
    selectionChanged?: () => void;
    impactOccurred?: (style: "light" | "medium" | "heavy" | "rigid" | "soft") => void;
    notificationOccurred?: (kind: "success" | "error") => void;
  };
  BackButton?: TelegramBackButton;
  onEvent?: (eventType: TelegramEventType, eventHandler: () => void) => void;
  offEvent?: (eventType: TelegramEventType, eventHandler: () => void) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

interface TelegramSafeAreaVars {
  "--tg-safe-area-inset-top": string;
  "--tg-safe-area-inset-bottom": string;
  "--tg-safe-area-inset-left": string;
  "--tg-safe-area-inset-right": string;
  "--tg-content-safe-area-inset-top": string;
  "--tg-content-safe-area-inset-bottom": string;
  "--tg-content-safe-area-inset-left": string;
  "--tg-content-safe-area-inset-right": string;
}

const SDK_SCRIPT_ID = "telegram-web-app-sdk";
let sdk: ReturnType<typeof import("./telegram-sdk.ts").startTelegramSdk>;
let chromeColor: string | undefined;
const viewportListeners = new Set<() => void>();

function parseHashParams(hash: string): Map<string, string> {
  const result = new Map<string, string>();
  const trimmed = hash.trim().replace(/^#/, "").replace(/^\?/, "");
  if (!trimmed) {
    return result;
  }

  for (const part of trimmed.split("&")) {
    if (!part) {
      continue;
    }
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      result.set(part, "");
      continue;
    }
    const rawKey = part.slice(0, eqIndex);
    const rawVal = part.slice(eqIndex + 1);
    let key = rawKey;
    let val = rawVal;
    try {
      key = decodeURIComponent(rawKey);
    } catch {
      key = rawKey;
    }
    try {
      val = decodeURIComponent(rawVal);
    } catch {
      val = rawVal;
    }
    result.set(key, val);
  }
  return result;
}

export function extractInitDataFromHash(hash: string): string {
  const params = parseHashParams(hash);
  const raw = params.get("tgWebAppData");
  return raw ? raw.trim() : "";
}

export function isTelegramLaunchHash(hash: string): boolean {
  const params = parseHashParams(hash);
  return params.has("tgWebAppData") || params.has("tgWebAppPlatform");
}

function toSafePx(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "0px";
  }
  return `${Math.round(value)}px`;
}

export function computeTelegramSafeAreaVars(
  safe?: Partial<SafeAreaInset>,
  content?: Partial<SafeAreaInset>,
): Partial<TelegramSafeAreaVars> {
  const vars: Partial<TelegramSafeAreaVars> = {};
  if (safe) {
    vars["--tg-safe-area-inset-top"] = toSafePx(safe.top);
    vars["--tg-safe-area-inset-bottom"] = toSafePx(safe.bottom);
    vars["--tg-safe-area-inset-left"] = toSafePx(safe.left);
    vars["--tg-safe-area-inset-right"] = toSafePx(safe.right);
  }
  if (content) {
    vars["--tg-content-safe-area-inset-top"] = toSafePx(content.top);
    vars["--tg-content-safe-area-inset-bottom"] = toSafePx(content.bottom);
    vars["--tg-content-safe-area-inset-left"] = toSafePx(content.left);
    vars["--tg-content-safe-area-inset-right"] = toSafePx(content.right);
  }
  return vars;
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window.Telegram?.WebApp ?? null;
}

export function getMiniAppInitData(): string {
  const tg = getTelegramWebApp();
  if (tg && typeof tg.initData === "string" && tg.initData.trim() !== "") {
    return tg.initData.trim();
  }
  if (typeof window !== "undefined") {
    return extractInitDataFromHash(window.location.hash);
  }
  return "";
}

export function getMiniAppUserId(): number | null {
  const unsafeId = getTelegramWebApp()?.initDataUnsafe?.user?.id;
  if (typeof unsafeId === "number" && Number.isSafeInteger(unsafeId) && unsafeId > 0) {
    return unsafeId;
  }
  const initData = getMiniAppInitData();
  if (!initData) {
    return null;
  }
  const rawUser = new URLSearchParams(initData).get("user");
  if (!rawUser) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(rawUser);
    if (typeof parsed === "object" && parsed !== null && "id" in parsed) {
      const id = parsed.id;
      if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
        return id;
      }
    }
  } catch {
    // Malformed user JSON in initData must not break the launch.
  }
  return null;
}

export function getMiniAppStartParam(): string | null {
  const startParam = new URLSearchParams(getMiniAppInitData()).get("start_param")
    ?? getTelegramWebApp()?.initDataUnsafe?.start_param;
  return startParam?.trim() || null;
}

export function isTelegramMiniApp(): boolean {
  if (getMiniAppInitData() !== "") {
    return true;
  }
  const tg = getTelegramWebApp();
  if (tg && typeof tg.platform === "string" && tg.platform !== "" && tg.platform !== "unknown") {
    return true;
  }
  if (typeof window !== "undefined" && isTelegramLaunchHash(window.location.hash)) {
    return true;
  }
  return false;
}

type HapticKind = "selection" | "light" | "success" | "error";
let lastHaptic: { kind: HapticKind; at: number } | undefined;

export function selectionHaptic(): void {
  if (isTelegramMiniApp()) {
    telegramHaptic("selection");
    return;
  }
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) navigator.vibrate?.(12);
}

export function telegramHaptic(kind: HapticKind): void {
  try {
    const tg = getTelegramWebApp();
    const haptics = sdk?.haptics ?? tg?.HapticFeedback;
    if (
      !haptics ||
      !isTelegramMiniApp() ||
      !tg?.isVersionAtLeast?.("6.1") ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const at = window.performance.now();
    if (lastHaptic?.kind === kind && at - lastHaptic.at < 80) return;

    if (kind === "selection") {
      haptics.selectionChanged?.();
    } else if (kind === "light") {
      haptics.impactOccurred?.("light");
    } else {
      haptics.notificationOccurred?.(kind);
    }
    lastHaptic = { kind, at };
  } catch {
    // An unavailable native bridge must never interrupt a form action.
  }
}

export function isTelegramQrScannerSupported(): boolean {
  if (sdk?.scan) return true;
  if (!isTelegramMiniApp()) {
    return false;
  }
  const tg = getTelegramWebApp();
  if (!tg || typeof tg.showScanQrPopup !== "function" || typeof tg.isVersionAtLeast !== "function") {
    return false;
  }
  try {
    return tg.isVersionAtLeast("6.4") === true;
  } catch {
    return false;
  }
}

export function openTelegramQrScanner(onText: (text: string) => void): boolean {
  if (!isTelegramQrScannerSupported()) {
    return false;
  }
  const text = "Наведите камеру на QR-код чека";
  if (sdk?.scan) {
    try {
      return sdk.scan(text, onText);
    } catch {
      // Older hosts can advertise the method without accepting the call.
    }
  }
  const tg = getTelegramWebApp();
  if (!tg || typeof tg.showScanQrPopup !== "function") {
    return false;
  }
  let handled = false;
  try {
    tg.showScanQrPopup({ text }, (rawText) => {
      if (handled) {
        return true;
      }
      if (typeof rawText !== "string") {
        return false;
      }
      const text = rawText.trim();
      if (text === "") {
        return false;
      }
      handled = true;
      onText(text);
      return true;
    });
    return true;
  } catch {
    return false;
  }
}

function applySafeAreaVarsToDocument(tg: TelegramWebApp): void {
  if (typeof document === "undefined") {
    return;
  }
  const viewport = sdk?.viewport();
  const vars = computeTelegramSafeAreaVars(
    viewport?.safeAreaInsets ?? tg.safeAreaInset,
    viewport?.contentSafeAreaInsets ?? tg.contentSafeAreaInset,
  );
  const root = document.documentElement;
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }
}

function ignoreUnsupported(fn: () => void): void {
  try {
    fn();
  } catch {
    // Older Telegram WebApp clients omit or throw on newer bridge methods.
  }
}

function attachTelegramSdk(onAttach: (tg: TelegramWebApp, fromLoad: boolean) => (() => void) | void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  let bound = false;
  let cleanupBound: (() => void) | void;
  let scriptEl: HTMLScriptElement | null = null;
  let onLoadHandler: (() => void) | null = null;

  const bind = (tg: TelegramWebApp, fromLoad: boolean) => {
    if (bound) return;
    bound = true;
    cleanupBound = onAttach(tg, fromLoad);
  };

  const existing = getTelegramWebApp();
  if (existing) {
    bind(existing, false);
  } else {
    const candidate = document.getElementById(SDK_SCRIPT_ID);
    if (candidate instanceof HTMLScriptElement) {
      scriptEl = candidate;
      onLoadHandler = () => {
        const loaded = getTelegramWebApp();
        if (loaded) bind(loaded, true);
      };
      scriptEl.addEventListener("load", onLoadHandler);
    }
  }

  return () => {
    cleanupBound?.();
    cleanupBound = undefined;
    if (scriptEl && onLoadHandler) {
      scriptEl.removeEventListener("load", onLoadHandler);
    }
  };
}

export function getTelegramViewport() {
  if (!isTelegramMiniApp()) return null;
  const state = sdk?.viewport();
  return state ? { viewportHeight: state.height, viewportStableHeight: state.stableHeight } : getTelegramWebApp();
}

export function subscribeTelegramViewport(listener: () => void) {
  return attachTelegramSdk(tg => {
    viewportListeners.add(listener);
    tg.onEvent?.("viewportChanged", listener);
    listener();
    return () => {
      viewportListeners.delete(listener);
      tg.offEvent?.("viewportChanged", listener);
    };
  });
}

export function initTelegramWebApp(onSdkReady?: () => void): () => void {
  return attachTelegramSdk((tg) => {
    const syncSafeAreas = () => {
      applySafeAreaVarsToDocument(tg);
    };

    let disposed = false;
    if (isTelegramMiniApp()) {
      // Keep launch synchronous, including clients without a full Telegram WebView.
      if (window.Telegram && "WebView" in window.Telegram) {
        void import("./telegram-sdk.ts").then(({ startTelegramSdk }) => {
          if (disposed || sdk) return;
          sdk = startTelegramSdk(() => {
            syncSafeAreas();
            for (const listener of viewportListeners) listener();
          });
          if (sdk?.colors && chromeColor) syncTelegramChromeColors(chromeColor);
          if (sdk?.backButton) {
            if (backEntries.length) showBackButton(sdk.backButton);
            else ignoreUnsupported(sdk.backButton.hide);
          }
        }).catch(() => {
          // Keep the host WebApp bridge when the lazy chunk or launch parameters are unavailable.
        });
      }
      ignoreUnsupported(() => tg.ready());
      ignoreUnsupported(() => tg.expand());
    }

    syncSafeAreas();
    tg.onEvent?.("safeAreaChanged", syncSafeAreas);
    tg.onEvent?.("contentSafeAreaChanged", syncSafeAreas);
    onSdkReady?.();

    return () => {
      disposed = true;
      if (sdk) {
        if (attachedBackButton === sdk.backButton) detachBackButton();
        sdk.close();
        sdk = undefined;
      }
      tg.offEvent?.("safeAreaChanged", syncSafeAreas);
      tg.offEvent?.("contentSafeAreaChanged", syncSafeAreas);
    };
  });
}

export function syncTelegramChromeColors(color: string): void {
  if (!isTelegramMiniApp()) {
    return;
  }
  const tg = getTelegramWebApp();
  if (!tg) {
    return;
  }
  chromeColor = color;
  const colors = sdk?.colors;
  const rgb = /^#[a-f0-9]{6}$/i.test(color) ? color as `#${string}` : undefined;
  ignoreUnsupported(() => rgb && colors?.header ? colors.header(rgb) : tg.setHeaderColor?.(color));
  ignoreUnsupported(() => rgb && colors?.background ? colors.background(rgb) : tg.setBackgroundColor?.(color));
  ignoreUnsupported(() => rgb && colors?.bottom ? colors.bottom(rgb) : tg.setBottomBarColor?.(color));
}

interface TelegramBackEntry {
  onBack: () => void;
  priority: number;
}

const backEntries: TelegramBackEntry[] = [];
let attachedBackButton: TelegramBackButton | null = null;
let attachedBackHandler: (() => void) | null = null;

function topBackEntry(): TelegramBackEntry | undefined {
  let top: TelegramBackEntry | undefined;
  for (const entry of backEntries) {
    if (!top || entry.priority >= top.priority) top = entry;
  }
  return top;
}

function detachBackButton(): void {
  const button = attachedBackButton;
  const handler = attachedBackHandler;
  attachedBackButton = null;
  attachedBackHandler = null;
  if (!button || !handler) return;
  ignoreUnsupported(() => {
    button.offClick(handler);
    button.hide();
  });
}

function showBackButton(button: TelegramBackButton): void {
  if (attachedBackButton !== button) {
    detachBackButton();
    const handler = () => topBackEntry()?.onBack();
    attachedBackButton = button;
    attachedBackHandler = handler;
    ignoreUnsupported(() => button.onClick(handler));
  }
  ignoreUnsupported(() => button.show());
}

export function syncTelegramBackButton(visible: boolean, onBack: () => void, priority = 0): () => void {
  if (!isTelegramMiniApp()) {
    return () => {};
  }
  const backButton = sdk?.backButton ?? getTelegramWebApp()?.BackButton;
  if (!backButton) {
    return () => {};
  }

  if (!visible) {
    if (backEntries.length === 0) {
      if (attachedBackButton === backButton) detachBackButton();
      else ignoreUnsupported(() => backButton.hide());
    }
    return () => {};
  }

  const entry = { onBack, priority };
  backEntries.push(entry);
  showBackButton(backButton);

  return () => {
    const index = backEntries.lastIndexOf(entry);
    if (index >= 0) backEntries.splice(index, 1);
    if (!backEntries.length) detachBackButton();
  };
}

export function subscribeTelegramTheme(listener: () => void): () => void {
  return attachTelegramSdk((tg, fromLoad) => {
    tg.onEvent?.("themeChanged", listener);
    if (fromLoad) listener();
    return () => tg.offEvent?.("themeChanged", listener);
  });
}
