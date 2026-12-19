import type {
  CarCheatSheet,
  CarCheatSheetBattery,
  CarCheatSheetBatteryType,
  CarCheatSheetBulbs,
  CarCheatSheetFluids,
  CarCheatSheetWheels,
  CarCheatSheetWipers,
  TireSeason,
} from "@shared/types";

export const CHEAT_SHEET_CACHE_PREFIX = "checkin:cheat-sheet:v1:";
export const CHEAT_SHEET_CACHE_VERSION = 1;

export type CheatSheetTireSeason = TireSeason | "";

export interface CheatSheetContext {
  vin: string;
  engine: string;
  plate: string;
  activeTireSize: string;
  activeTireSeason: CheatSheetTireSeason;
}

export interface OfflineCheatSheet {
  version: 1;
  savedAt: number;
  userId: number;
  carId: number;
  sheet: CarCheatSheet;
  context: CheatSheetContext;
}

type RecordObj = Record<string, unknown>;

const BATTERY_TYPES = new Set<CarCheatSheetBatteryType>(["", "agm", "efb", "standard"]);
const TIRE_SEASONS = new Set<CheatSheetTireSeason>(["", "summer", "winter"]);
const ENVELOPE_KEYS = new Set(["version", "savedAt", "userId", "carId", "sheet", "context"]);
const SHEET_KEYS = new Set(["fluids", "wheels", "wipers", "battery", "bulbs", "updatedAt"]);
const FLUIDS_KEYS = ["engineOil", "transmission", "coolant", "brakeFluid"] as const;
const FLUIDS_ALLOWED_KEYS = new Set<string>([...FLUIDS_KEYS, "fuelTankLiters"]);
const WHEELS_KEYS = ["pressureFront", "pressureRear", "pressureLoaded", "lugTorqueNm", "fasteners"] as const;
const WIPERS_KEYS = ["driver", "passenger", "rear", "mount"] as const;
const BATTERY_KEYS = ["capacityAh", "cca", "type", "polarity", "dimensions"] as const;
const BULBS_KEYS = ["lowBeam", "highBeam", "fog", "turnSignal"] as const;
const CONTEXT_KEYS = new Set(["vin", "engine", "plate", "activeTireSize", "activeTireSeason"]);

function isRecord(v: unknown): v is RecordObj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isStr(v: unknown): v is string {
  return typeof v === "string";
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function isPosInt(v: unknown): v is number {
  return isNum(v) && Number.isSafeInteger(v) && v > 0;
}
function isNonNegInt(v: unknown): v is number {
  return isNum(v) && Number.isSafeInteger(v) && v >= 0;
}
function hasOnlyKeys(raw: RecordObj, keys: Set<string>): boolean {
  return Object.keys(raw).every((key) => keys.has(key));
}
const MAX_CHEAT_SHEET_FIELD_RUNES = 120;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidSheetField(v: unknown): v is string {
  return isStr(v) && !CONTROL_CHAR_RE.test(v) && [...v].length <= MAX_CHEAT_SHEET_FIELD_RUNES;
}

function isValidTimestamp(v: unknown): v is string {
  return isStr(v) && RFC3339_RE.test(v) && !Number.isNaN(Date.parse(v));
}

function readStringFields<K extends string>(raw: RecordObj, keys: readonly K[]): Record<K, string> | null {
  const out = {} as Record<K, string>;
  for (const key of keys) {
    const value = raw[key];
    if (!isValidSheetField(value)) return null;
    out[key] = value;
  }
  return out;
}

function parseFluids(raw: unknown): CarCheatSheetFluids | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, FLUIDS_ALLOWED_KEYS)) return null;
  const base = readStringFields(raw, FLUIDS_KEYS);
  if (!base) return null;
  if (raw.fuelTankLiters !== undefined) {
    if (!isValidSheetField(raw.fuelTankLiters)) return null;
    return { ...base, fuelTankLiters: raw.fuelTankLiters };
  }
  return base;
}

function parseWheels(raw: unknown): CarCheatSheetWheels | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, new Set(WHEELS_KEYS))) return null;
  return readStringFields(raw, WHEELS_KEYS);
}

function parseWipers(raw: unknown): CarCheatSheetWipers | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, new Set(WIPERS_KEYS))) return null;
  return readStringFields(raw, WIPERS_KEYS);
}

function parseBattery(raw: unknown): CarCheatSheetBattery | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, new Set(BATTERY_KEYS))) return null;
  const values = readStringFields(raw, BATTERY_KEYS);
  if (!values || !BATTERY_TYPES.has(values.type as CarCheatSheetBatteryType)) return null;
  return { ...values, type: values.type as CarCheatSheetBatteryType };
}

function parseBulbs(raw: unknown): CarCheatSheetBulbs | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, new Set(BULBS_KEYS))) return null;
  return readStringFields(raw, BULBS_KEYS);
}

function parseCarCheatSheet(raw: unknown): CarCheatSheet | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, SHEET_KEYS)) return null;
  const fluids = parseFluids(raw.fluids);
  const wheels = parseWheels(raw.wheels);
  const wipers = parseWipers(raw.wipers);
  const battery = parseBattery(raw.battery);
  const bulbs = parseBulbs(raw.bulbs);
  if (!fluids || !wheels || !wipers || !battery || !bulbs) return null;
  if (raw.updatedAt !== undefined && !isValidTimestamp(raw.updatedAt)) return null;
  return {
    fluids,
    wheels,
    wipers,
    battery,
    bulbs,
    ...(raw.updatedAt !== undefined ? { updatedAt: raw.updatedAt } : {}),
  };
}

function parseContext(raw: unknown): CheatSheetContext | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, CONTEXT_KEYS)) return null;
  if (
    !isStr(raw.vin) || !isStr(raw.engine) || !isStr(raw.plate) ||
    !isStr(raw.activeTireSize) || !isStr(raw.activeTireSeason) ||
    !TIRE_SEASONS.has(raw.activeTireSeason as CheatSheetTireSeason)
  ) return null;
  return {
    vin: raw.vin,
    engine: raw.engine,
    plate: raw.plate,
    activeTireSize: raw.activeTireSize,
    activeTireSeason: raw.activeTireSeason as CheatSheetTireSeason,
  };
}

function validateEnvelope(raw: unknown): OfflineCheatSheet | null {
  if (!isRecord(raw) || !hasOnlyKeys(raw, ENVELOPE_KEYS)) return null;
  if (
    raw.version !== CHEAT_SHEET_CACHE_VERSION || !isNonNegInt(raw.savedAt) ||
    !isPosInt(raw.userId) || !isPosInt(raw.carId)
  ) return null;
  const sheet = parseCarCheatSheet(raw.sheet);
  const context = parseContext(raw.context);
  if (!sheet || !context) return null;
  return {
    version: CHEAT_SHEET_CACHE_VERSION,
    savedAt: raw.savedAt,
    userId: raw.userId,
    carId: raw.carId,
    sheet,
    context,
  };
}

function localStorageOrNull(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function cheatSheetCacheKey(userId: number, carId: number): string {
  return `${CHEAT_SHEET_CACHE_PREFIX}${userId}:${carId}`;
}

export function parseOfflineCheatSheet(raw: string | null): OfflineCheatSheet | null {
  if (!raw) return null;
  try {
    return validateEnvelope(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function loadOfflineCheatSheet(userId: number, carId: number): OfflineCheatSheet | null {
  const storage = localStorageOrNull();
  if (!storage) return null;
  const key = cheatSheetCacheKey(userId, carId);
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const parsed = parseOfflineCheatSheet(raw);
    if (!parsed || parsed.userId !== userId || parsed.carId !== carId) {
      storage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveOfflineCheatSheet(input: {
  userId: number;
  carId: number;
  sheet: CarCheatSheet;
  context: CheatSheetContext;
  savedAt?: number;
}): boolean {
  const storage = localStorageOrNull();
  if (!storage) return false;
  try {
    const envelope = validateEnvelope({
      version: CHEAT_SHEET_CACHE_VERSION,
      savedAt: input.savedAt ?? Date.now(),
      userId: input.userId,
      carId: input.carId,
      sheet: input.sheet,
      context: input.context,
    });
    if (!envelope) return false;
    storage.setItem(cheatSheetCacheKey(input.userId, input.carId), JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function clearOfflineCheatSheetsForUser(userId: number): void {
  const storage = localStorageOrNull();
  if (!storage) return;
  const userPrefix = `${CHEAT_SHEET_CACHE_PREFIX}${userId}:`;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(userPrefix)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}

export function clearOfflineCheatSheets(): void {
  const storage = localStorageOrNull();
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(CHEAT_SHEET_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}
