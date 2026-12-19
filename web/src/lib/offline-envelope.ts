import { isCurrency } from "./exchange.ts";
import type { CarOption, CarResponse, ModuleFeatures, SessionAccess, SessionResponse, User } from "@shared/types";
import { clearOfflineCheatSheets } from "./cheat-sheet-cache.ts";

export const OFFLINE_ENVELOPE_KEY = "checkin:offline-envelope:v1";
export const OFFLINE_ENVELOPE_VERSION = 1;

export interface OfflineEnvelope {
  version: 1;
  savedAt: number;
  userId: number;
  user: User;
  access?: SessionAccess;
  features?: ModuleFeatures;
  cars: CarOption[];
  car: CarResponse | null;
}

type RecordObj = Record<string, unknown>;

const ACCESS_STATUS = new Set(["club_member", "invited_guest", "read_only"]);
const ACCESS_TIER = new Set(["club", "guest", "read_only"]);
const ACCESS_SOURCE = new Set(["owner", "whitelist", "channel", "invite", "none"]);
const ACCESS_ROLE_OPT = new Set(["club_member", "invited_guest", "read_only", "owner", "whitelist", "no_access"]);
const CAR_ACCESS_ROLE = new Set(["owner", "editor"]);
const PHOTO_STYLE = new Set(["cover", "studio"]);
const COVER_SOURCE = new Set(["catalog", "custom", "default"]);
const ENVELOPE_KEYS = new Set(["version", "savedAt", "userId", "user", "access", "features", "cars", "car"]);

function isRecord(v: unknown): v is RecordObj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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
function isStr(v: unknown): v is string {
  return typeof v === "string";
}
function isBool(v: unknown): v is boolean {
  return typeof v === "boolean";
}
function isNullStr(v: unknown): v is string | null {
  return v === null || isStr(v);
}
function isOptStr(v: unknown): v is string | undefined {
  return v === undefined || isStr(v);
}
function isOptBool(v: unknown): v is boolean | undefined {
  return v === undefined || isBool(v);
}
function isNullNum(v: unknown): v is number | null {
  return v === null || isNum(v);
}
function isEnum<T extends string>(v: unknown, set: Set<string>): v is T {
  return isStr(v) && set.has(v);
}

function parseUser(raw: unknown): User | null {
  if (!isRecord(raw) || !isRecord(raw.notifications)) return null;
  const n = raw.notifications;
  if (
    !isPosInt(raw.id) || !isNum(raw.telegramId) || !isStr(raw.displayName) ||
    !isOptStr(raw.avatarUrl) || !isOptStr(raw.interfaceTourVersion) ||
    !isNum(raw.carLimit) || !isNum(raw.activeCarCount) ||
    !isBool(n.dueSoon) || !isBool(n.overdue) || !isBool(n.monthlyReport) || !isBool(n.missedFuel)
  ) return null;
  return {
    id: raw.id,
    telegramId: raw.telegramId,
    displayName: raw.displayName,
    ...(raw.avatarUrl !== undefined ? { avatarUrl: raw.avatarUrl } : {}),
    ...(raw.interfaceTourVersion !== undefined ? { interfaceTourVersion: raw.interfaceTourVersion } : {}),
    carLimit: raw.carLimit,
    activeCarCount: raw.activeCarCount,
    notifications: {
      dueSoon: n.dueSoon,
      overdue: n.overdue,
      monthlyReport: n.monthlyReport,
      missedFuel: n.missedFuel,
    },
  };
}

function parseAccess(raw: unknown): SessionAccess | null {
  if (!isRecord(raw)) return null;
  if (
    !isEnum<SessionAccess["status"]>(raw.status, ACCESS_STATUS) ||
    !isEnum<SessionAccess["tier"]>(raw.tier, ACCESS_TIER) ||
    !isEnum<SessionAccess["source"]>(raw.source, ACCESS_SOURCE) ||
    !isOptBool(raw.chatMember) || !isNullStr(raw.checkedAt) || !isOptStr(raw.tributeUrl) ||
    (raw.role !== undefined && !isEnum(raw.role, ACCESS_ROLE_OPT)) ||
    !isOptBool(raw.read_only) ||
    (raw.max_cars !== undefined && !isNullNum(raw.max_cars)) ||
    (raw.invites_left !== undefined && !isNullNum(raw.invites_left)) ||
    !isOptStr(raw.subscribe_url)
  ) return null;
  return {
    status: raw.status,
    tier: raw.tier,
    source: raw.source,
    ...(raw.chatMember !== undefined ? { chatMember: raw.chatMember } : {}),
    checkedAt: raw.checkedAt,
    ...(raw.tributeUrl !== undefined ? { tributeUrl: raw.tributeUrl } : {}),
    ...(raw.role !== undefined ? { role: raw.role as SessionAccess["role"] } : {}),
    ...(raw.read_only !== undefined ? { read_only: raw.read_only } : {}),
    ...(raw.max_cars !== undefined ? { max_cars: raw.max_cars } : {}),
    ...(raw.invites_left !== undefined ? { invites_left: raw.invites_left } : {}),
    ...(raw.subscribe_url !== undefined ? { subscribe_url: raw.subscribe_url } : {}),
  };
}

function parseCarOption(raw: unknown): CarOption | null {
  if (!isRecord(raw)) return null;
  if (
    !isBool(raw.onboardingPending) || !isPosInt(raw.id) ||
    !isStr(raw.name) || raw.name.length < 1 ||
    (raw.currency !== undefined && !isCurrency(raw.currency)) || !isNullStr(raw.archivedAt) ||
    !isEnum<CarOption["accessRole"]>(raw.accessRole, CAR_ACCESS_ROLE) ||
    !isOptStr(raw.ownerDisplayName) || !isBool(raw.writesAllowed)
  ) return null;
  return {
    onboardingPending: raw.onboardingPending,
    id: raw.id,
    name: raw.name,
    ...(raw.currency !== undefined && { currency: raw.currency }),
    archivedAt: raw.archivedAt,
    accessRole: raw.accessRole,
    ...(raw.ownerDisplayName !== undefined ? { ownerDisplayName: raw.ownerDisplayName } : {}),
    writesAllowed: raw.writesAllowed,
  };
}

function parseStudioLights(raw: unknown): CarResponse["studioLights"] | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const out: NonNullable<CarResponse["studioLights"]> = [];
  for (const item of raw) {
    if (!isRecord(item) || !isNum(item.x) || !isNum(item.y) || !isNum(item.rx) || !isNum(item.ry)) {
      return null;
    }
    out.push({ x: item.x, y: item.y, rx: item.rx, ry: item.ry });
  }
  return out;
}

function parseCarResponse(raw: unknown): CarResponse | null {
  if (!isRecord(raw) || !isRecord(raw.fuelStats)) return null;
  const fs = raw.fuelStats;
  const studioLights = parseStudioLights(raw.studioLights);
  if (
    studioLights === null ||
    !isPosInt(raw.id) || !isStr(raw.name) || raw.name.length < 1 ||
    (raw.currency !== undefined && !isCurrency(raw.currency)) || !isNullStr(raw.archivedAt) ||
    !isEnum<CarResponse["accessRole"]>(raw.accessRole, CAR_ACCESS_ROLE) ||
    !isOptStr(raw.ownerDisplayName) || !isBool(raw.writesAllowed) ||
    !isOptBool(raw.pilotEnabled) || !isStr(raw.spec) || !isStr(raw.plate) ||
    !isNum(raw.odometerKm) || !isNullStr(raw.odometerUpdatedAt) ||
    !isNullStr(raw.photoUrl) ||
    (raw.photoPreviewUrl !== undefined && !isNullStr(raw.photoPreviewUrl)) ||
    !isOptBool(raw.studioCover) || !isNum(raw.photoFocalY) ||
    !isEnum<CarResponse["photoStyle"]>(raw.photoStyle, PHOTO_STYLE) ||
    !isStr(raw.bodyCode) || !isStr(raw.coverCatalogId) ||
    !isEnum<CarResponse["coverSource"]>(raw.coverSource, COVER_SOURCE) ||
    !isStr(raw.coverUrl) || !isStr(raw.coverShareUrl) ||
    !isNullNum(fs.avgLitersPer100Km) || !isNullNum(fs.lastPricePerLiterKopecks)
  ) return null;
  return {
    id: raw.id,
    name: raw.name,
    ...(raw.currency !== undefined && { currency: raw.currency }),
    archivedAt: raw.archivedAt,
    accessRole: raw.accessRole,
    ...(raw.ownerDisplayName !== undefined ? { ownerDisplayName: raw.ownerDisplayName } : {}),
    writesAllowed: raw.writesAllowed,
    ...(raw.pilotEnabled !== undefined ? { pilotEnabled: raw.pilotEnabled } : {}),
    spec: raw.spec,
    plate: raw.plate,
    odometerKm: raw.odometerKm,
    odometerUpdatedAt: raw.odometerUpdatedAt,
    photoUrl: raw.photoUrl,
    ...(raw.photoPreviewUrl !== undefined ? { photoPreviewUrl: raw.photoPreviewUrl } : {}),
    ...(raw.studioCover !== undefined ? { studioCover: raw.studioCover } : {}),
    ...(studioLights !== undefined ? { studioLights } : {}),
    photoFocalY: raw.photoFocalY,
    photoStyle: raw.photoStyle,
    bodyCode: raw.bodyCode,
    coverCatalogId: raw.coverCatalogId,
    coverSource: raw.coverSource,
    coverUrl: raw.coverUrl,
    coverShareUrl: raw.coverShareUrl,
    fuelStats: {
      avgLitersPer100Km: fs.avgLitersPer100Km,
      lastPricePerLiterKopecks: fs.lastPricePerLiterKopecks,
    },
  };
}

function validateEnvelope(raw: unknown): OfflineEnvelope | null {
  if (!isRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ENVELOPE_KEYS.has(key)) return null;
  }
  if (raw.version !== OFFLINE_ENVELOPE_VERSION || !isNonNegInt(raw.savedAt) || !isPosInt(raw.userId)) {
    return null;
  }
  const user = parseUser(raw.user);
  if (!user || raw.userId !== user.id) return null;

  let access: SessionAccess | undefined;
  if (raw.access !== undefined) {
    const parsedAccess = parseAccess(raw.access);
    if (!parsedAccess) return null;
    access = parsedAccess;
  }

  let features: ModuleFeatures | undefined;
  if (raw.features !== undefined) {
    if (!isRecord(raw.features)) return null;
    const { bmw, club, pilot } = raw.features;
    if (typeof bmw !== "boolean" || typeof club !== "boolean" || typeof pilot !== "boolean") return null;
    features = { bmw, club, pilot };
  }

  if (!Array.isArray(raw.cars)) return null;
  const cars: CarOption[] = [];
  for (const item of raw.cars) {
    const option = parseCarOption(item);
    if (!option) return null;
    cars.push(option);
  }

  let car: CarResponse | null = null;
  if (raw.car !== null) {
    car = parseCarResponse(raw.car);
    if (!car || !cars.some((option) => option.id === car?.id && (option.currency ?? "RUB") === (car?.currency ?? "RUB"))) return null;
  }

  return {
    version: OFFLINE_ENVELOPE_VERSION,
    savedAt: raw.savedAt,
    userId: raw.userId,
    user,
    ...(access !== undefined ? { access } : {}),
    ...(features ? { features } : {}),
    cars,
    car,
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

export function parseOfflineEnvelope(raw: string | null): OfflineEnvelope | null {
  if (!raw) return null;
  try {
    return validateEnvelope(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function loadOfflineEnvelope(): OfflineEnvelope | null {
  const storage = localStorageOrNull();
  if (!storage) return null;
  try {
    const raw = storage.getItem(OFFLINE_ENVELOPE_KEY);
    if (raw === null) return null;
    const parsed = parseOfflineEnvelope(raw);
    if (!parsed) storage.removeItem(OFFLINE_ENVELOPE_KEY);
    return parsed;
  } catch {
    return null;
  }
}

function writeEnvelope(envelope: OfflineEnvelope): boolean {
  const storage = localStorageOrNull();
  if (!storage) return false;
  try {
    const parsed = validateEnvelope(envelope);
    if (!parsed) return false;
    storage.setItem(OFFLINE_ENVELOPE_KEY, JSON.stringify(parsed));
    return true;
  } catch {
    return false;
  }
}

export function saveOfflineEnvelope(input: {
  user: User;
  access?: SessionAccess;
  features?: ModuleFeatures;
  cars: CarOption[];
  car?: CarResponse | null;
  savedAt?: number;
}): boolean {
  const existing = loadOfflineEnvelope();
  let car = input.car ?? null;
  if (input.car === undefined && existing?.userId === input.user.id && existing.car &&
      input.cars.some((option) => option.id === existing.car?.id && (option.currency ?? "RUB") === (existing.car?.currency ?? "RUB"))) {
    car = existing.car;
  }
  return writeEnvelope({
    version: OFFLINE_ENVELOPE_VERSION,
    savedAt: input.savedAt ?? Date.now(),
    userId: input.user.id,
    user: input.user,
    ...(input.access ? { access: input.access } : {}),
    ...(input.features ? { features: input.features } : {}),
    cars: input.cars,
    car,
  });
}

export function saveOfflineSessionEnvelope(input: {
  user: User;
  access?: SessionAccess;
  features?: ModuleFeatures;
  cars: CarOption[];
  car?: CarResponse | null;
}): boolean {
  return saveOfflineEnvelope(input);
}

export function saveOfflineCarEnvelope(userId: number, car: CarResponse): boolean {
  const existing = loadOfflineEnvelope();
  if (!existing || existing.userId !== userId) return false;
  if (!existing.cars.some((option) => option.id === car.id && (option.currency ?? "RUB") === (car.currency ?? "RUB"))) return false;
  return writeEnvelope({
    ...existing,
    savedAt: Date.now(),
    car,
  });
}

export function clearOfflineEnvelope(): void {
  clearOfflineCheatSheets();
  const storage = localStorageOrNull();
  if (!storage) return;
  try {
    storage.removeItem(OFFLINE_ENVELOPE_KEY);
  } catch {
    // Storage can be unavailable in private or restricted contexts.
  }
}

/**
 * Offline Mini App reopen is allowed for the cached envelope owner, or when the
 * launch carries no user id to compare against. A different Telegram user can
 * never read another account's cached garage.
 */
export function offlineSessionAllowsMiniAppUser(
  envelope: OfflineEnvelope | null,
  miniAppUserId: number | null,
): boolean {
  if (!envelope) return false;
  if (miniAppUserId === null) return true;
  return envelope.user.telegramId === miniAppUserId;
}

/** Minimal authenticated session used only when the network cannot answer. */
export function sessionFromOfflineEnvelope(envelope: OfflineEnvelope): SessionResponse {
  return {
    authenticated: true,
    isAdmin: false,
    user: envelope.user,
    cars: envelope.cars,
    ...(envelope.access ? { access: envelope.access } : {}),
    ...(envelope.features ? { features: envelope.features } : {}),
    authModes: { telegramOidc: false, telegramMiniApp: false, devBypass: false, invitations: false },
  };
}
