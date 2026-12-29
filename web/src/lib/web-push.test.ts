import assert from "node:assert/strict";
import test from "node:test";
import {
  detectWebPushSupport,
  getBrowserPushDevice,
  guessDeviceLabel,
  pushEndpointHash,
  unsubscribeBrowserPush,
  urlBase64ToUint8Array,
} from "./web-push.ts";

test("urlBase64ToUint8Array decodes url-safe base64 with and without padding", () => {
  assert.deepEqual(Array.from(urlBase64ToUint8Array("AQID")), [1, 2, 3]);
  assert.deepEqual(Array.from(urlBase64ToUint8Array("-_8")), [251, 255]);
  assert.deepEqual(Array.from(urlBase64ToUint8Array("AQIDBA==")), [1, 2, 3, 4]);
  const key = urlBase64ToUint8Array("BOr_c-1234567890_abcdefghijklmnopqrstuvwxyz");
  assert.equal(key instanceof Uint8Array, true);
  assert.ok(key.length > 8);
});

test("detectWebPushSupport reports capabilities, permission and iOS install hint", () => {
  const supported = detectWebPushSupport(
    { userAgent: "Mozilla/5.0 Chrome/120.0.0.0", serviceWorker: {} },
    { PushManager: function PushManager() {}, Notification: { permission: "default" }, matchMedia: () => ({ matches: false }) },
  );
  assert.deepEqual(supported, { supported: true, permission: "default", needsIosInstall: false });

  const denied = detectWebPushSupport(
    { userAgent: "Mozilla/5.0 Chrome/120.0.0.0", serviceWorker: {} },
    { PushManager: function PushManager() {}, Notification: { permission: "denied" } },
  );
  assert.deepEqual(denied, { supported: true, permission: "denied", needsIosInstall: false });

  const iosSafari = detectWebPushSupport(
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1", serviceWorker: {} },
    { PushManager: function PushManager() {}, Notification: { permission: "default" } },
  );
  assert.deepEqual(iosSafari, { supported: true, permission: "default", needsIosInstall: true });

  const installedIos = detectWebPushSupport(
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15", standalone: true, serviceWorker: {} },
    { PushManager: function PushManager() {}, Notification: { permission: "granted" } },
  );
  assert.deepEqual(installedIos, { supported: true, permission: "granted", needsIosInstall: false });

  const unsupported = detectWebPushSupport({ userAgent: "Mozilla/5.0" }, { Notification: { permission: "default" } });
  assert.deepEqual(unsupported, { supported: false, permission: "default", needsIosInstall: false });

  const noNotification = detectWebPushSupport({ userAgent: "Mozilla/5.0", serviceWorker: {} }, { PushManager: function PushManager() {} });
  assert.deepEqual(noNotification, { supported: false, permission: "unsupported", needsIosInstall: false });
});

test("guessDeviceLabel returns concise browser and system labels", () => {
  assert.equal(
    guessDeviceLabel({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" }),
    "Chrome · macOS",
  );
  assert.equal(
    guessDeviceLabel({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1" }),
    "Safari · iPhone",
  );
  assert.equal(
    guessDeviceLabel({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0" }),
    "Firefox · Windows",
  );
  assert.equal(
    guessDeviceLabel({ userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36" }),
    "Chrome · Android",
  );
  assert.equal(guessDeviceLabel({ userAgent: "" }), "Browser · Device");
});

function withNavigator<T>(value: unknown, run: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value });
  return run().finally(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete (globalThis as { navigator?: unknown }).navigator;
  });
}

test("device matching uses the API fingerprint and keeps other subscriptions intact", async () => {
  const hash = "65c51f39012f23a72c48f0455dd52cee340784f60db778d07e1076f34a34964f";
  assert.equal(await pushEndpointHash("https://push.example/device"), hash);
  const subscription = { endpoint: "https://push.example/other", unsubscribe: () => assert.fail("wrong device") };
  const nav = { serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }) } };
  assert.equal(await withNavigator(nav, () => unsubscribeBrowserPush(hash)), null);
});

test("browser push distinguishes an unregistered device from an unavailable service worker", async () => {
  const subscription = { endpoint: "https://push.example/current", unsubscribe: async () => true };
  const navigatorLike = {
    serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }) },
  };
  assert.deepEqual(await withNavigator(navigatorLike, getBrowserPushDevice), { hash: await pushEndpointHash(subscription.endpoint) });

  const emptyNavigator = {
    serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => null } }) },
  };
  assert.deepEqual(await withNavigator(emptyNavigator, getBrowserPushDevice), { hash: null });
  const noWorker = { serviceWorker: { getRegistration: async () => undefined } };
  assert.equal(await withNavigator(noWorker, getBrowserPushDevice), null);

  const failingNavigator = {
    serviceWorker: { getRegistration: async () => { throw new Error("denied"); } },
  };
  assert.equal(await withNavigator(failingNavigator, getBrowserPushDevice), null);

  assert.equal(
    await withNavigator(undefined, getBrowserPushDevice),
    null,
  );
});

test("unsubscribeBrowserPush unsubscribes and returns the endpoint", async () => {
  let unsubscribed = false;
  const subscription = {
    endpoint: "https://push.example/stale",
    unsubscribe: async () => {
      unsubscribed = true;
      return true;
    },
  };
  const navigatorLike = {
    serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }) },
  };
  assert.equal(await withNavigator(navigatorLike, unsubscribeBrowserPush), "https://push.example/stale");
  assert.equal(unsubscribed, true);

  const emptyNavigator = {
    serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => null } }) },
  };
  assert.equal(await withNavigator(emptyNavigator, unsubscribeBrowserPush), null);

  const missingRegistrationNavigator = {
    serviceWorker: { getRegistration: async () => undefined },
  };
  assert.equal(await withNavigator(missingRegistrationNavigator, unsubscribeBrowserPush), null);
});
