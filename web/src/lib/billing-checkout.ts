// A checkout key identifies a retry of one Pay operation. The scope is a
// server-generated identifier for the current account, link and price.
export function checkoutKey(storage: Pick<Storage, "getItem" | "setItem">, scope: string, generate: () => string): string {
  const slot = "checkin:pay:checkout:" + scope;
  const existing = storage.getItem(slot);
  if (existing) return existing;
  const key = generate();
  storage.setItem(slot, key);
  return key;
}

export function finishCheckout(storage: Pick<Storage, "getItem" | "removeItem">, scope: string, key: string) {
  const slot = "checkin:pay:checkout:" + scope;
  if (storage.getItem(slot) === key) storage.removeItem(slot);
}
