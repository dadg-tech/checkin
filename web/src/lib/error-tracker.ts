import type { ClientErrorKind, ClientErrorRequest } from "@shared/types";
import type { RuntimeMode } from "../domain/ports/platform.ts";
import type { WebVitalMetric } from "../domain/ports/telemetry.ts";
import { isTelegramMiniApp } from "./telegram.ts";

const ENDPOINT = "/api/v1/client-errors";
const WINDOW_MS = 60_000;

let windowStart = 0;
const recentKinds = new Set<ClientErrorKind>();
let installed = false;
let webVitalReports = 0;
const MAX_VITAL_REPORTS = 20;

type WebVitalPayload = Pick<WebVitalMetric, "name" | "value" | "rating"> & {
  runtimeMode: RuntimeMode;
};

const vitalNames = new Set(["CLS", "FCP", "INP", "LCP", "TTFB"]);
const vitalRatings = new Set(["good", "needs-improvement", "poor"]);
const runtimeModes = new Set(["browser", "pwa", "telegram"]);

export function reportWebVital({ name, value, rating, runtimeMode }: WebVitalPayload): void {
  if (typeof fetch !== "function" || webVitalReports >= MAX_VITAL_REPORTS) return;
  if (!vitalNames.has(name) || !vitalRatings.has(rating) || !runtimeModes.has(runtimeMode)) return;
  if (!Number.isFinite(value) || value < 0 || value > (name === "CLS" ? 1_000 : 3_600_000)) return;

  webVitalReports++;
  const rounded = name === "CLS" ? Math.round(value * 1_000) / 1_000 : Math.round(value);
  postDiagnostic({ name, value: rounded, rating, runtimeMode }, "omit");
}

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
  postDiagnostic(payload, "same-origin");
}

function postDiagnostic(payload: ClientErrorRequest | WebVitalPayload, credentials: "same-origin" | "omit"): void {
  try {
    void fetch(ENDPOINT, {
      method: "POST",
      credentials,
      ...(credentials === "omit" && { referrerPolicy: "no-referrer" }),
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
