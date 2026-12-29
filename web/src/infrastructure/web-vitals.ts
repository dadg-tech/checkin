import { onCLS, onFCP, onINP, onLCP, onTTFB } from "web-vitals";
import type { PlatformPort } from "../domain/ports/platform.ts";
import type { TelemetryPort } from "../domain/ports/telemetry.ts";
import { reportWebVital } from "../lib/error-tracker.ts";
import { browserPlatform } from "./browserPlatform.ts";

const webVitals = [onLCP, onINP, onCLS, onFCP, onTTFB];

export function createWebVitalsTelemetry(
  platform: PlatformPort,
  report = reportWebVital,
): TelemetryPort {
  return {
    reportWebVital({ name, value, rating }) {
      report({ name, value, rating, runtimeMode: platform.getRuntimeMode() });
    },
  };
}

let started = false;

export function startWebVitals(): void {
  if (started) return;
  started = true;
  const telemetry = createWebVitalsTelemetry(browserPlatform);
  for (const observe of webVitals) observe(telemetry.reportWebVital);
}
