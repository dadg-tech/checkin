import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDraft, validateExpenseDraft } from "./draft.ts";
import { convertedMinor, exchangeToKopecks, parseRateMicros, readExchange } from "./exchange.ts";

test("rate guidance matches the currency converter's six-place precision and upper bound", () => {
  assert.equal(parseRateMicros("0,000001"), 1);
  assert.equal(parseRateMicros("99999999.999999"), 99_999_999_999_999);
  for (const rate of ["", "0", "-1", "1e3", "100000000", "0.0000001", "1,2.3"]) {
    assert.equal(parseRateMicros(rate), null);
    assert.equal(readExchange("EUR", "10", rate), null);
  }
});

test("manual exchange rounds once and accepts decimal commas", () => {
  assert.equal(exchangeToKopecks("1,25", "93.5"), 11688);
  assert.equal(exchangeToKopecks("1000", "0,003511"), 351);
  assert.equal(exchangeToKopecks("0.01", "0.5"), 1);
  for (const rate of ["0", "-1", "1e3", "", "0.0000001", "10000000"]) {
    assert.equal(exchangeToKopecks("11", rate), null);
  }
});

test("foreign currency is preserved on create and edit, with the car's own ledger", () => {
  const exchange = readExchange("RUB", "10,25", "0.011250");
  assert.ok(exchange);
  const draft = { ...createEmptyDraft("wash", "2026-12-11"), amountInput: "0.12", exchange };
  const result = validateExpenseDraft(draft, "USD");
  assert.ok(result.ok);
  for (const body of [result.payload, result.updatePayload]) {
    assert.equal(body.ledgerCurrency, "USD");
    assert.equal(body.amountKopecks, 12);
    assert.deepEqual(body.exchange, { currency: "RUB", amountMinor: 1025, rateMicros: 11250 });
  }
  assert.equal(validateExpenseDraft(draft, "RUB").ok, false);
  assert.equal(validateExpenseDraft({ ...draft, amountInput: "0.11" }, "USD").ok, false);
});

test("conversions enforce input and result limits even with very large intermediate products", () => {
  const exchange = { currency: "USD", amountMinor: 10_000_000_000, rateMicros: 1_000_000 };
  assert.equal(convertedMinor(exchange), 10_000_000_000);
  assert.equal(convertedMinor({ ...exchange, amountMinor: 10_000_000_001, rateMicros: 1 }), null);
  assert.equal(convertedMinor({ ...exchange, rateMicros: 1_000_001 }), null);
  assert.equal(convertedMinor({ ...exchange, rateMicros: 1.5 }), null);
  assert.equal(convertedMinor({ ...exchange, currency: "X" }), null);
});
