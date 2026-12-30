export interface WebPushNavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  serviceWorker?: unknown;
}

export interface WebPushWindowLike {
  PushManager?: unknown;
  Notification?: { permission?: NotificationPermission };
  matchMedia?: (query: string) => { matches: boolean };
}

export interface WebPushSupport {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  needsIosInstall: boolean;
}

function currentNavigator(): WebPushNavigatorLike | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as unknown as WebPushNavigatorLike);
}

function currentWindow(): WebPushWindowLike | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as WebPushWindowLike);
}

export function isIosDevice(nav: WebPushNavigatorLike | undefined): boolean {
  if (!nav) return false;
  const userAgent = nav.userAgent ?? "";
  return /iPhone|iPad|iPod/i.test(userAgent) ||
    (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1);
}

function isStandalone(nav: WebPushNavigatorLike | undefined, win: WebPushWindowLike | undefined): boolean {
  if (nav?.standalone === true) return true;
  try {
    return win?.matchMedia?.("(display-mode: standalone)").matches === true;
  } catch {
    return false;
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const normalized = base64String.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const raw = atob(padded);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    output[index] = raw.charCodeAt(index);
  }
  return output;
}

export function detectWebPushSupport(
  nav: WebPushNavigatorLike | undefined = currentNavigator(),
  win: WebPushWindowLike | undefined = currentWindow(),
): WebPushSupport {
  const permission = win?.Notification?.permission ?? "unsupported";
  const needsIosInstall = isIosDevice(nav) && !isStandalone(nav, win);
  const supported = !!nav?.serviceWorker && !!win?.PushManager && !!win?.Notification;
  return { supported, permission, needsIosInstall };
}

export function guessDeviceLabel(nav: WebPushNavigatorLike | undefined = currentNavigator()): string {
  const userAgent = nav?.userAgent ?? "";
  const ios = isIosDevice(nav);
  let browser = "Browser";
  if (/Edg\//.test(userAgent)) browser = "Edge";
  else if (/OPR\//.test(userAgent)) browser = "Opera";
  else if (/YaBrowser\//.test(userAgent)) browser = "Yandex";
  else if (/Firefox\/|FxiOS\//.test(userAgent)) browser = "Firefox";
  else if (/CriOS\/|Chrome\//.test(userAgent)) browser = "Chrome";
  else if (/Safari\//.test(userAgent)) browser = "Safari";

  let system = "Device";
  if (/iPad/i.test(userAgent) || (nav?.platform === "MacIntel" && (nav?.maxTouchPoints ?? 0) > 1)) {
    system = "iPad";
  } else if (/iPhone|iPod/i.test(userAgent)) {
    system = "iPhone";
  } else if (/Android/i.test(userAgent)) {
    system = "Android";
  } else if (/Macintosh|Mac OS X/i.test(userAgent)) {
    system = "macOS";
  } else if (/Windows/i.test(userAgent)) {
    system = "Windows";
  } else if (/Linux/i.test(userAgent)) {
    system = "Linux";
  } else if (ios) {
    system = "iPhone";
  }
  return `${browser} · ${system}`;
}

function sameApplicationServerKey(
  existing: ArrayBuffer | ArrayBufferView | null | undefined,
  expected: Uint8Array<ArrayBuffer>,
): boolean {
  if (!existing) return false;
  const bytes = existing instanceof ArrayBuffer
    ? new Uint8Array(existing)
    : ArrayBuffer.isView(existing)
      ? new Uint8Array(existing.buffer, existing.byteOffset, existing.byteLength)
      : null;
  if (!bytes || bytes.length !== expected.length) return false;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== expected[index]) return false;
  }
  return true;
}

export async function subscribeBrowserPush(vapidPublicKey: string): Promise<PushSubscription> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    throw new Error("Service workers are unavailable");
  }
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.pushManager) throw new Error("Service workers are unavailable");
  const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
  const existing = await registration.pushManager.getSubscription();
  if (existing) {
    if (sameApplicationServerKey(existing.options.applicationServerKey, applicationServerKey)) return existing;
    await existing.unsubscribe();
  }
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey,
  });
}

export async function pushEndpointHash(endpoint: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function unsubscribeBrowserPush(expectedHash?: string): Promise<string | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return null;
  const endpoint = subscription.endpoint;
  if (expectedHash && await pushEndpointHash(endpoint) !== expectedHash) return null;
  await subscription.unsubscribe();
  return endpoint;
}

export async function getBrowserPushDevice(): Promise<{ hash: string | null } | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.pushManager) return null;
    const subscription = await registration.pushManager.getSubscription();
    return { hash: subscription ? await pushEndpointHash(subscription.endpoint) : null };
  } catch {
    return null;
  }
}
