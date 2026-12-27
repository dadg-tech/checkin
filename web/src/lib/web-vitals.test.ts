import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeMode } from "../domain/ports/platform.ts";
import type { WebVitalMetric } from "../domain/ports/telemetry.ts";
import { createWebVitalsTelemetry } from "../infrastructure/web-vitals.ts";

test("the Web Vitals telemetry adapter tags each sample with the current platform mode", (t) => {
  const modes: RuntimeMode[] = ["browser", "pwa", "telegram"];
  const names = ["LCP", "INP", "CLS", "FCP", "TTFB"] as const;
  for (const runtimeMode of modes) {
    const send = t.mock.fn();
    const telemetry = createWebVitalsTelemetry({ getRuntimeMode: () => runtimeMode }, send);
    const reports = names.map(name => {
      const sample: WebVitalMetric = { name, value: 0, rating: "good", id: "library-id", delta: 0 };
      telemetry.reportWebVital(sample);
      return [{ name, value: 0, rating: "good", runtimeMode }];
    });
    assert.deepEqual(send.mock.calls.map(call => call.arguments), reports);
  }
});
