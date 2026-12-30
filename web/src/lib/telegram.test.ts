import assert from "node:assert/strict";
import test from "node:test";
import {
  computeTelegramSafeAreaVars,
  extractInitDataFromHash,
  getMiniAppUserId,
  getTelegramViewport,
  initTelegramWebApp,
  subscribeTelegramViewport,
  isTelegramLaunchHash,
  syncTelegramBackButton,
  telegramHaptic,
  type TelegramWebApp,
} from "./telegram.ts";

test("extractInitDataFromHash decodes tgWebAppData cleanly", () => {
  const rawInitData =
    "query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A123456789%2C%22first_name%22%3A%22Alex%22%7D&auth_date=1733900000&hash=abcdef123456";
  const hash = `#tgWebAppData=${encodeURIComponent(rawInitData)}&tgWebAppVersion=8.0&tgWebAppPlatform=ios`;

  assert.equal(extractInitDataFromHash(hash), rawInitData);
  assert.equal(isTelegramLaunchHash(hash), true);
});

test("getMiniAppUserId reads the Telegram user id from initDataUnsafe or initData", () => {
  const rawInitData =
    "query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A123456789%2C%22first_name%22%3A%22Alex%22%7D&auth_date=1733900000&hash=abcdef123456";
  const tg: TelegramWebApp = {
    initData: rawInitData,
    platform: "ios",
    version: "8.0",
    ready() {},
    expand() {},
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const win = {
    Telegram: { WebApp: tg },
    location: { hash: "" },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  try {
    assert.equal(getMiniAppUserId(), 123456789);
    tg.initDataUnsafe = { user: { id: 987654321 } };
    assert.equal(getMiniAppUserId(), 987654321);
    // A malformed unsafe id falls back to the signed initData user.
    tg.initDataUnsafe = { user: { id: 0 } };
    assert.equal(getMiniAppUserId(), 123456789);
    tg.initData = "";
    win.location.hash = `#tgWebAppData=${encodeURIComponent(rawInitData)}&tgWebAppPlatform=ios`;
    assert.equal(getMiniAppUserId(), 123456789);
    tg.initData = "query_id=x&user=%7Bbroken&hash=abcdef";
    win.location.hash = "";
    assert.equal(getMiniAppUserId(), null);
    tg.initData = "query_id=x&hash=abcdef";
    assert.equal(getMiniAppUserId(), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("extractInitDataFromHash handles empty, missing, and malformed hash values safely", () => {
  assert.equal(extractInitDataFromHash(""), "");
  assert.equal(extractInitDataFromHash("#"), "");
  assert.equal(extractInitDataFromHash("#section=journal"), "");
  assert.equal(isTelegramLaunchHash("#section=journal"), false);
  assert.equal(isTelegramLaunchHash("#tgWebAppPlatform=tdesktop"), true);
  // Malformed percent encoding should not throw
  assert.equal(extractInitDataFromHash("#tgWebAppData=%E0%A4%A&tgWebAppPlatform=ios"), "%E0%A4%A");
});

test("computeTelegramSafeAreaVars omits undefined groups so native Telegram CSS vars are not clobbered", () => {
  assert.deepEqual(computeTelegramSafeAreaVars(), {});

  assert.deepEqual(
    computeTelegramSafeAreaVars({ top: 59.4, bottom: 34, left: -5, right: Number.NaN }),
    {
      "--tg-safe-area-inset-top": "59px",
      "--tg-safe-area-inset-bottom": "34px",
      "--tg-safe-area-inset-left": "0px",
      "--tg-safe-area-inset-right": "0px",
    },
  );

  assert.deepEqual(
    computeTelegramSafeAreaVars(
      { top: 59.4, bottom: 34, left: -5, right: Number.NaN },
      { top: 44.6, bottom: 0, left: Number.POSITIVE_INFINITY, right: 12 },
    ),
    {
      "--tg-safe-area-inset-top": "59px",
      "--tg-safe-area-inset-bottom": "34px",
      "--tg-safe-area-inset-left": "0px",
      "--tg-safe-area-inset-right": "0px",
      "--tg-content-safe-area-inset-top": "45px",
      "--tg-content-safe-area-inset-bottom": "0px",
      "--tg-content-safe-area-inset-left": "0px",
      "--tg-content-safe-area-inset-right": "12px",
    },
  );
});

test("host-only Telegram keeps viewport updates and releases listeners without a native WebView", () => {
  const events = new Map<string, () => void>();
  const calls: string[] = [];
  const tg: TelegramWebApp = {
    initData: "", platform: "ios", version: "8.0",
    viewportHeight: 650, viewportStableHeight: 650,
    ready() { calls.push("ready"); },
    expand() { calls.push("expand"); },
    onEvent(name, listener) { events.set(name, listener); },
    offEvent(name, listener) { if (events.get(name) === listener) events.delete(name); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Telegram: { WebApp: tg }, location: { hash: "" } },
  });
  try {
    const stop = initTelegramWebApp(() => calls.push("attached"));
    const heights: Array<number | undefined> = [];
    const unsubscribe = subscribeTelegramViewport(() => heights.push(getTelegramViewport()?.viewportHeight));
    tg.viewportHeight = 340;
    events.get("viewportChanged")?.();
    assert.deepEqual(calls, ["ready", "expand", "attached"]);
    assert.deepEqual(heights, [650, 340]);
    assert.equal(getTelegramViewport()?.viewportStableHeight, 650);
    unsubscribe();
    stop();
    assert.equal(events.size, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("syncTelegramBackButton invokes only the top overlay and restores the parent", () => {
  const calls: string[] = [];
  let visible = false;
  const listeners = new Set<() => void>();
  const tg: TelegramWebApp = {
    initData: "",
    platform: "ios",
    version: "8.0",
    ready() {},
    expand() {},
    BackButton: {
      show() { visible = true; },
      hide() { visible = false; },
      onClick: (callback) => { listeners.add(callback); },
      offClick: (callback) => { listeners.delete(callback); },
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Telegram: { WebApp: tg }, location: { hash: "" } },
  });
  try {
    const closeParent = syncTelegramBackButton(true, () => calls.push("parent"));
    const closePreview = syncTelegramBackButton(true, () => calls.push("preview"), 1);
    assert.equal(visible, true);
    assert.equal(listeners.size, 1);
    for (const listener of listeners) listener();
    assert.deepEqual(calls, ["preview"]);
    closePreview();
    assert.equal(visible, true);
    for (const listener of listeners) listener();
    assert.deepEqual(calls, ["preview", "parent"]);
    closeParent();
    assert.equal(visible, false);
    assert.equal(listeners.size, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("telegramHaptic only signals supported Mini Apps and respects motion preferences", () => {
  const calls: string[] = [];
  const tg: TelegramWebApp = {
    initData: "",
    platform: "unknown",
    version: "6.1",
    ready() {},
    expand() {},
    isVersionAtLeast: (version) => version === "6.1",
    HapticFeedback: {
      selectionChanged: () => calls.push("selection"),
      impactOccurred: (style) => calls.push(`impact:${style}`),
      notificationOccurred: (kind) => calls.push(kind),
    },
  };
  let reduce = false;
  let now = 0;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      Telegram: { WebApp: tg },
      location: { hash: "" },
      performance: { now: () => now },
      matchMedia: (query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)" }),
    },
  });
  try {
    telegramHaptic("selection"); // Browser with the Telegram SDK loaded
    tg.platform = "ios";
    reduce = true;
    telegramHaptic("error");
    reduce = false;
    const supports = tg.isVersionAtLeast;
    tg.isVersionAtLeast = () => false;
    telegramHaptic("success");
    tg.isVersionAtLeast = undefined;
    telegramHaptic("selection");
    assert.deepEqual(calls, []);

    tg.isVersionAtLeast = supports;
    telegramHaptic("selection");
    telegramHaptic("selection");
    now += 100;
    telegramHaptic("selection");
    telegramHaptic("light");
    telegramHaptic("success");
    telegramHaptic("error");
    assert.deepEqual(calls, ["selection", "selection", "impact:light", "success", "error"]);

    tg.HapticFeedback = { selectionChanged() { throw new Error("Bridge unavailable"); } };
    assert.doesNotThrow(() => telegramHaptic("selection"));
    assert.doesNotThrow(() => telegramHaptic("success"));
    tg.HapticFeedback = undefined;
    assert.doesNotThrow(() => telegramHaptic("error"));
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
