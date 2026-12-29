export const expenseRecoveryPrefix = "checkin:expense-recovery:";

export interface ExpenseRecovery {
  idempotencyKey: string;
  expenseId?: number;
}

function scopePrefix(userId: number, carId: number): string {
  return `${expenseRecoveryPrefix}${userId}:${carId}:`;
}

export function rememberExpenseRecovery(userId: number, carId: number, recovery: ExpenseRecovery) {
  try {
    window.sessionStorage.setItem(
      scopePrefix(userId, carId) + recovery.idempotencyKey,
      recovery.expenseId === undefined ? "" : String(recovery.expenseId),
    );
  } catch {
    // Retry remains available in the open form when storage is unavailable.
  }
}

export function loadExpenseRecoveries(userId: number, carId: number): ExpenseRecovery[] {
  const prefix = scopePrefix(userId, carId);
  try {
    const storage = window.sessionStorage;
    const recoveries: ExpenseRecovery[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const idempotencyKey = key.slice(prefix.length);
      const value = storage.getItem(key);
      if (value === "") {
        recoveries.push({ idempotencyKey });
      } else {
        const expenseId = Number(value);
        if (Number.isSafeInteger(expenseId) && expenseId > 0) recoveries.push({ idempotencyKey, expenseId });
      }
    }
    return recoveries;
  } catch {
    return [];
  }
}

export function forgetExpenseRecovery(userId: number, carId: number, idempotencyKey: string) {
  try {
    window.sessionStorage.removeItem(scopePrefix(userId, carId) + idempotencyKey);
  } catch {
    // The live recovery can still be dismissed.
  }
}

export function clearExpenseRecoveries(userId: number) {
  try {
    const storage = window.sessionStorage;
    const prefix = `${expenseRecoveryPrefix}${userId}:`;
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch {
    // Storage might be disabled for this tab.
  }
}
