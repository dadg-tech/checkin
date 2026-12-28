import assert from "node:assert/strict";
import test from "node:test";
import { LatestFXRequest } from "./fx-lookup.ts";

test("stale FX lookup is ignored after currency, ledger, or date change", () => {
  const guard = new LatestFXRequest("EUR|RUB|2025-03-10");
  const first = guard.start("EUR|RUB|2025-03-10");
  guard.updateKey("USD|RUB|2025-03-10");
  assert.equal(guard.isCurrent(first, "USD|RUB|2025-03-10"), false);
  assert.equal(guard.isCurrent(first, "EUR|RUB|2025-03-10"), false);
  const second = guard.start("USD|RUB|2025-03-10");
  guard.invalidate();
  assert.equal(guard.isCurrent(second, "USD|RUB|2025-03-10"), false);
  const third = guard.start("USD|EUR|2025-03-11");
  assert.equal(guard.isCurrent(second, "USD|EUR|2025-03-11"), false);
  assert.equal(guard.isCurrent(third, "USD|EUR|2025-03-11"), true);
});
