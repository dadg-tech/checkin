export const workshopDraftPrefix = "checkin:workshop-draft:";

// Never serialize receipts or photos. The caller can offer reattachment after a reload.
const workshopFiles = new Map<string, File>();

export function readWorkshopFile(key: string) {
  return workshopFiles.get(key);
}

export interface VisitDraftSelection {
  selectedSymptomIds?: number[];
  selectedTaskIds?: number[];
}

function visitSelectionIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is number =>
    typeof id === "number" && Number.isSafeInteger(id) && id > 0))];
}

// Older stored drafts have no selection fields. Read them as empty and keep
// only positive integer IDs so a corrupted draft cannot poison queries.
export function normalizeVisitSelection(selection: VisitDraftSelection) {
  return {
    selectedSymptomIds: visitSelectionIds(selection.selectedSymptomIds),
    selectedTaskIds: visitSelectionIds(selection.selectedTaskIds),
  };
}

export function workshopDraftKey(
  { userId, carId, currency }: { userId: number; carId: number; currency: string },
  kind: "visit" | "estimate" | "estimate:assistant" | `estimate:${number}` | `order:${number}`,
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

export function writeWorkshopDraft(key: string, value: unknown, file?: File | null) {
  workshopFiles.delete(key);
  try {
    const storage = window.sessionStorage;
    if (value === undefined) storage.removeItem(key);
    else {
      storage.setItem(key, JSON.stringify(value));
      if (file) workshopFiles.set(key, file);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearWorkshopDrafts(userId: number) {
  const prefix = `${workshopDraftPrefix}${userId}:`;
  for (const key of workshopFiles.keys()) {
    if (key.startsWith(prefix)) workshopFiles.delete(key);
  }
  try {
    const storage = window.sessionStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch {
    // Storage may be disabled.
  }
}
