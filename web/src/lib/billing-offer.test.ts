import assert from "node:assert/strict";
import { test } from "node:test";
import { billingDuration } from "./billing-offer.ts";

test("billing distinguishes fixed day terms from calendar periods in both languages", () => {
  assert.equal(billingDuration({ kind: "fixed", count: 30, unit: "day" }, "ru"), "30 дней");
  assert.equal(billingDuration({ kind: "calendar", count: 1, unit: "month" }, "ru"), "1 месяц");
  assert.equal(billingDuration({ kind: "calendar", count: 1, unit: "year" }, "en"), "1 year");
  assert.equal(billingDuration({ kind: "calendar", count: 12, unit: "month" }, "en"), "12 months");
});
