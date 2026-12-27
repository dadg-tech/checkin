export const workshopDraftPrefix = "checkin:workshop-draft:";

export function workshopDraftKey(
  { userId, carId, currency }: { userId: number; carId: number; currency: string },
  kind: "visit" | "estimate" | "estimate:assistant" | `estimate:${number}`,
) {
  return `${workshopDraftPrefix}${userId}:${carId}:${currency}:${kind}`;
}

export function readWorkshopDraft<T>(key: string): T | undefined {
  try {
    const value = window.sessionStorage.getItem(key);
    return value ? JSON.parse(value) as T : undefined;
  } catch {
    return undefined;
  }
}

export function writeWorkshopDraft(key: string, value: unknown) {
  try {
    const storage = window.sessionStorage;
    if (value === undefined) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function clearWorkshopDrafts(userId: number) {
  try {
    const storage = window.sessionStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(`${workshopDraftPrefix}${userId}:`)) storage.removeItem(key);
    }
  } catch {
    // Storage may be disabled.
  }
}
