import assert from "node:assert/strict";
import test from "node:test";
import { reportClientError, reportWebVital } from "./error-tracker.ts";

test("reportClientError deduplicates identical errors and sends JSON payload", () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    reportClientError("error");
    reportClientError("error");
    assert.equal(calls.length, 1);
    const first = calls[0];
    assert.ok(first);
    assert.equal(first.url, "/api/v1/client-errors");
    assert.deepEqual(first.body, { source: "web", kind: "error" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Web Vitals reports send four allowlisted fields, without credentials or referrer", (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) => new Response());
  const metric = {
    name: "CLS",
    value: 0.12345,
    rating: "needs-improvement",
    runtimeMode: "pwa",
    id: "metric-id",
    delta: 0.12345,
    entries: [{ name: "/private-resource" }],
    carId: 42,
    userId: 123,
  } as const;

  reportWebVital({ ...metric, value: Number.NaN });
  reportWebVital({ ...metric, value: -1 });
  reportWebVital({ ...metric, value: 2_000 });
  assert.equal(fetch.mock.callCount(), 0);

  reportWebVital(metric);
  reportWebVital({ ...metric, name: "LCP", value: 2_501.6 });
  const calls = fetch.mock.calls.map(({ arguments: [url, init] }) => {
    assert.equal(url, "/api/v1/client-errors");
    assert.ok(init);
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.keepalive, true);
    assert.ok(typeof init.body === "string");
    const body: unknown = JSON.parse(init.body);
    return body;
  });
  assert.deepEqual(calls, [
    { name: "CLS", value: 0.123, rating: "needs-improvement", runtimeMode: "pwa" },
    { name: "LCP", value: 2_502, rating: "needs-improvement", runtimeMode: "pwa" },
  ]);

  for (let i = 0; i < 25; i++) reportWebVital(metric);
  assert.equal(fetch.mock.callCount(), 20);
});
