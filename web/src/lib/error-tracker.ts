import type { ClientErrorKind, ClientErrorRequest } from "@shared/types";
import { isTelegramMiniApp } from "./telegram.ts";

const ENDPOINT = "/api/v1/client-errors";
const WINDOW_MS = 60_000;

let windowStart = 0;
const recentKinds = new Set<ClientErrorKind>();
let installed = false;

export function reportClientError(kind: ClientErrorKind): void {
  if (typeof fetch !== "function") return;
  const now = Date.now();
  if (now - windowStart >= WINDOW_MS) {
    windowStart = now;
    recentKinds.clear();
  }
  if (recentKinds.has(kind)) return;
  recentKinds.add(kind);
  const payload: ClientErrorRequest = { source: isTelegramMiniApp() ? "miniapp" : "web", kind };
  try {
    void fetch(ENDPOINT, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {
    // Error reporting must never throw back into app code.
  }
}

export function initErrorTracker(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", () => reportClientError("error"));
  window.addEventListener("unhandledrejection", () => reportClientError("unhandledrejection"));
}
