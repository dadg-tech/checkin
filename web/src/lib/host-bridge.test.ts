import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindBackButton, copyText, navigateToApp, openExternalUrl } from "./host-bridge.ts";

function setGlobal(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}

test("opens external links via Telegram or a referrer-free browser tab", t => {
  const opened: unknown[][] = [];
  const webApp = { initData: "", platform: "unknown", openLink: (...args: unknown[]) => opened.push(args) };
  setGlobal(t, "window", {
    Telegram: { WebApp: webApp }, location: { hash: "" },
    open: (...args: unknown[]) => opened.push(args),
  });
  const url = "https://www.autodoc.ru/";
  openExternalUrl(url);
  webApp.platform = "android";
  openExternalUrl(url);
  assert.deepEqual(opened, [[url, "_blank", "noopener,noreferrer"], [url]]);
});

test("navigates only within the host and preserves Telegram launch data", t => {
  const location = new URL("https://garage.example/?car=5#tgWebAppData=signed");
  const assigned: string[] = [];
  setGlobal(t, "window", { location: Object.assign(location, { assign: (url: string) => assigned.push(url) }) });
  navigateToApp("/parts/?car=5&tab=tires");
  navigateToApp("https://elsewhere.example/");
  navigateToApp("//elsewhere.example/");
  assert.deepEqual(assigned, ["https://garage.example/parts/?car=5&tab=tires#tgWebAppData=signed"]);
});

test("binds and cleans up the native back button", t => {
  const calls: string[] = [];
  let handler: (() => void) | undefined;
  setGlobal(t, "window", { Telegram: { WebApp: {
    initData: "signed",
    BackButton: {
      onClick: (callback: () => void) => { handler = callback; },
      offClick: (callback: () => void) => { assert.equal(handler, callback); handler = undefined; },
      show: () => calls.push("show"),
      hide: () => calls.push("hide"),
    },
  } } });
  const cleanup = bindBackButton(() => calls.push("back"));
  handler?.();
  cleanup();
  assert.equal(handler, undefined);
  assert.deepEqual(calls, ["show", "back", "hide"]);
});

test("copies through the browser clipboard only on invocation", async t => {
  const copied: string[] = [];
  setGlobal(t, "document", {});
  setGlobal(t, "navigator", { clipboard: { writeText: async (text: string) => { copied.push(text); } } });
  assert.deepEqual(copied, []);
  assert.equal(await copyText("article"), true);
  assert.deepEqual(copied, ["article"]);
});

test("routes direct Telegram links to the native Telegram opener", t => {
  const telegram: string[] = [];
  const external: string[] = [];
  setGlobal(t, "window", {
    Telegram: { WebApp: { initData: "signed", openTelegramLink: (url: string) => telegram.push(url),
      openLink: (url: string) => external.push(url) } },
    location: { hash: "" },
  });
  const deepLink = "https://t.me/garage_bot/parts?startapp=c42-tires-wheels";
  openExternalUrl(deepLink);
  openExternalUrl("https://t.me.example.org/");
  assert.deepEqual(telegram, [deepLink]);
  assert.deepEqual(external, ["https://t.me.example.org/"]);
});
