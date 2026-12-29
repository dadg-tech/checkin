/* global self, clients */

const RENEW_PATH = "/api/v1/notifications/channels/web-push/renew";
const DEFAULT_URL = "/";

function sameOriginUrl(value) {
  try {
    const url = new URL(typeof value === "string" && value ? value : DEFAULT_URL, self.location.origin);
    return url.origin === self.location.origin ? url.href : self.location.origin + DEFAULT_URL;
  } catch {
    return self.location.origin + DEFAULT_URL;
  }
}

function payloadFromEvent(event) {
  if (!event.data) return {};
  try {
    const parsed = event.data.json();
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    try {
      return { body: event.data.text() };
    } catch {
      return {};
    }
  }
}

self.addEventListener("push", (event) => {
  const payload = payloadFromEvent(event);
  const title = typeof payload.title === "string" && payload.title.trim() ? payload.title : "Чек-ин";
  const options = {
    body: typeof payload.body === "string" ? payload.body : "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: sameOriginUrl(payload.url) },
  };
  if (typeof payload.tag === "string" && payload.tag) options.tag = payload.tag;
  if (payload.silent === true) options.silent = true;
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = sameOriginUrl(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of open) {
      try {
        if (new URL(client.url).origin !== self.location.origin) continue;
      } catch {
        continue;
      }
      if (typeof client.focus === "function") await client.focus();
      if (client.url !== target && typeof client.navigate === "function") {
        try {
          await client.navigate(target);
        } catch {
          // A client that cannot navigate still stays focused.
        }
      }
      return;
    }
    if (typeof self.clients.openWindow === "function") await self.clients.openWindow(target);
  })());
});

self.addEventListener("pushsubscriptionchange", (event) => {
  const old = event.oldSubscription;
  if (!old || !old.endpoint) return;
  event.waitUntil((async () => {
    let fresh = null;
    try {
      const key = old.options && old.options.applicationServerKey;
      if (!key) return;
      fresh = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
      const json = fresh.toJSON();
      if (!json.endpoint || !json.keys || !json.keys.p256dh || !json.keys.auth) return;
      const response = await fetch(RENEW_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          oldEndpoint: old.endpoint,
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        }),
      });
      if (response.status === 404 && fresh && typeof fresh.unsubscribe === "function") {
        try {
          await fresh.unsubscribe();
        } catch {
          // Best-effort cleanup; the server never stored this endpoint.
        }
      }
    } catch {
      // Best-effort renewal; the next page load can resubscribe.
    }
  })());
});
