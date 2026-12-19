import assert from "node:assert/strict";
import test from "node:test";
import { reportClientError } from "./error-tracker.ts";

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
