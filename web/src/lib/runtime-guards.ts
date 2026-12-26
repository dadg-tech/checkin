type RecordObj = Record<string, unknown>;

export function isRecord(v: unknown): v is RecordObj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isStr(v: unknown): v is string {
  return typeof v === "string";
}

export function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function isPosInt(v: unknown): v is number {
  return isNum(v) && Number.isSafeInteger(v) && v > 0;
}

export function isNonNegInt(v: unknown): v is number {
  return isNum(v) && Number.isSafeInteger(v) && v >= 0;
}

export function localStorageOrNull(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}
