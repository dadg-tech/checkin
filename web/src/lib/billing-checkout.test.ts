import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutKey, finishCheckout } from "./billing-checkout.ts";

test("checkout retries survive reloading and are isolated by server scope", () => {
  const persisted = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => persisted.get(key) ?? null,
    setItem: (key: string, value: string) => void persisted.set(key, value),
    removeItem: (key: string) => void persisted.delete(key),
  });
  let next = 0;
  const generate = () => String(++next);
  const first = checkoutKey(storage(), "account-one", generate);
  assert.equal(checkoutKey(storage(), "account-one", generate), first);
  const other = checkoutKey(storage(), "account-two", generate);
  assert.notEqual(other, first);
  finishCheckout(storage(), "account-two", first);
  assert.equal(checkoutKey(storage(), "account-two", generate), other);
  finishCheckout(storage(), "account-one", first);
  assert.notEqual(checkoutKey(storage(), "account-one", generate), first);
});
