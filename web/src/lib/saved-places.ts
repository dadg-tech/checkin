import { z } from "zod";
import type {
  DatePrecision, Expense, ParkingSession, SavedPlace, SavedPlaceCategory, SavedPlaceConflict,
  SavedPlaceConflictReason, ServiceLog,
} from "@shared/types";
export type { SavedPlace, SavedPlaceCategory, SavedPlaceConflict, SavedPlaceConflictReason, SavedPlaceParking } from "@shared/types";
import { generateIdempotencyKey } from "./draft.ts";
import { detectFuelStationBrand, parseFuelStationBrand } from "./fuel-stations.ts";
import { t } from "./i18n.ts";

export const SAVED_PLACES_STORAGE_PREFIX = "checkin:saved-places:";
const SAVED_PLACES_CHANGED = "checkin:saved-places-changed";

export const SAVED_PLACE_CATEGORIES: readonly SavedPlaceCategory[] = ["fuel", "service", "parking"];
export const SAVED_PLACE_FILTERS = ["all", ...SAVED_PLACE_CATEGORIES] as const;
export type SavedPlaceFilter = (typeof SAVED_PLACE_FILTERS)[number];

const parkingCityCodes = ["", "msk", "spb", "kzn"] as const;
const parkingSchema = z.strictObject({
  cityCode: z.enum(parkingCityCodes),
  zoneCode: z.string().max(32),
  hourlyRateKopecks: z.number().int().positive().max(10_000_000).nullable(),
});
const savedPlaceSchema = z.strictObject({
  id: z.uuidv4(),
  name: z.string().trim().min(1).max(120),
  category: z.enum(SAVED_PLACE_CATEGORIES),
  address: z.string().trim().max(200),
  note: z.string().trim().max(400),
  latitude: z.number().finite().min(-90).max(90).nullable(),
  longitude: z.number().finite().min(-180).max(180).nullable(),
  favorite: z.boolean(),
  expenseIds: z.array(z.number().int().positive()).max(500),
  serviceLogIds: z.array(z.number().int().positive()).max(500),
  dismissedExpenseIds: z.array(z.number().int().positive()).max(500).optional(),
  dismissedServiceLogIds: z.array(z.number().int().positive()).max(500).optional(),
  parking: parkingSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).refine(place => place.latitude === null
  ? place.longitude === null && place.address.length > 0
  : place.longitude !== null
).transform(({ dismissedExpenseIds, dismissedServiceLogIds, ...place }) => {
  const expenses = normalizeDismissedIds(dismissedExpenseIds, place.expenseIds);
  const logs = normalizeDismissedIds(dismissedServiceLogIds, place.serviceLogIds);
  return {
    ...place,
    ...(expenses.length > 0 ? { dismissedExpenseIds: expenses } : {}),
    ...(logs.length > 0 ? { dismissedServiceLogIds: logs } : {}),
  };
});

function normalizeDismissedIds(dismissed: number[] | undefined, linked: number[]) {
  const linkedIds = new Set(linked);
  return [...new Set(dismissed)].filter(id => !linkedIds.has(id)).sort((a, b) => a - b);
}
const savedPlacesSchema = z.array(savedPlaceSchema).max(500);
const conflictReasons = ["edited_both", "deleted_locally_edited_server", "edited_locally_deleted_server", "added_both"] as const satisfies readonly SavedPlaceConflictReason[];
const savedPlaceConflictSchema = z.strictObject({
  id: z.uuidv4(),
  name: z.string().trim().min(1).max(120),
  reason: z.enum(conflictReasons),
  local: savedPlaceSchema.nullable(),
  server: savedPlaceSchema.nullable(),
});
const savedPlaceConflictsSchema = z.array(savedPlaceConflictSchema).max(500);
const savedPlacesPendingSchema = z.strictObject({
  revision: z.number().int().positive(),
  basePlaces: savedPlacesSchema.optional(),
});

export function parseSavedPlaces(value: unknown): SavedPlace[] | null {
  const parsed = savedPlacesSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseSavedPlaceConflicts(value: unknown): SavedPlaceConflict[] | null {
  const parsed = savedPlaceConflictsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function keepLocalSavedPlaceConflicts(
  places: readonly SavedPlace[],
  conflicts: readonly SavedPlaceConflict[],
  now = Date.now(),
): SavedPlace[] {
  let next = [...places];
  for (const { id, local } of conflicts) {
    next = next.filter(place => place.id !== id);
    if (!local) continue;
    const expenses = new Set(local.expenseIds);
    const logs = new Set(local.serviceLogIds);
    next = next.map(place => {
      const expenseIds = place.expenseIds.filter(recordId => !expenses.has(recordId));
      const serviceLogIds = place.serviceLogIds.filter(recordId => !logs.has(recordId));
      if (expenseIds.length === place.expenseIds.length && serviceLogIds.length === place.serviceLogIds.length) return place;
      return { ...place, expenseIds, serviceLogIds, updatedAt: now };
    });
    next.push(local);
  }
  return next;
}

export interface SavedPlaceInput {
  name: string;
  category: SavedPlaceCategory;
  address?: string;
  note?: string;
  latitude: number | null;
  longitude: number | null;
  favorite?: boolean;
  parking?: SavedPlace["parking"];
}

type ParkingPlaceSource = Pick<ParkingSession, "latitude" | "longitude" | "spotNote" | "cityCode" | "zoneCode" | "hourlyRateKopecks">;

export function roundSavedPlaceCoordinate(value: number) {
  return Math.round(value * 1e5) / 1e5;
}

export function savedPlacesKey(userId: number, carId: number) {
  return `${SAVED_PLACES_STORAGE_PREFIX}${userId}:${carId}`;
}

export function savedPlacesPendingKey(userId: number, carId: number) {
  return `${savedPlacesKey(userId, carId)}:pending`;
}

export interface SavedPlacesPending {
  revision: number;
  basePlaces?: SavedPlace[];
}

export function loadSavedPlacesPendingMeta(userId: number, carId: number): SavedPlacesPending | null {
  if (!validScope(userId, carId)) return null;
  try {
    const raw = window.localStorage.getItem(savedPlacesPendingKey(userId, carId));
    if (!raw) return null;
    const parsed = savedPlacesPendingSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function loadSavedPlacesPending(userId: number, carId: number): number | null {
  return loadSavedPlacesPendingMeta(userId, carId)?.revision ?? null;
}

export function markSavedPlacesPending(userId: number, carId: number, revision: number, basePlaces?: SavedPlace[]) {
  if (!validScope(userId, carId)) return;
  try {
    const existing = basePlaces === undefined ? loadSavedPlacesPendingMeta(userId, carId)?.basePlaces : undefined;
    const base = basePlaces ?? existing;
    window.localStorage.setItem(savedPlacesPendingKey(userId, carId), JSON.stringify({
      revision,
      ...(base !== undefined ? { basePlaces: base } : {}),
    }));
  } catch {
    // The local cache still shows the change; the offline queue retains the snapshot.
  }
}

export function clearSavedPlacesPending(userId: number, carId: number, upToRevision: number) {
  if (!validScope(userId, carId)) return;
  try {
    const current = loadSavedPlacesPending(userId, carId);
    if (current !== null && current <= upToRevision) {
      window.localStorage.removeItem(savedPlacesPendingKey(userId, carId));
    }
  } catch {
    // The browser may deny access to storage.
  }
}

export function nextSavedPlacesRevision(userId: number, carId: number) {
  return Math.max(Date.now(), (loadSavedPlacesPending(userId, carId) ?? 0) + 1);
}

export function hasPendingSavedPlaces() {
  try {
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(SAVED_PLACES_STORAGE_PREFIX) && key.endsWith(":pending") && storage.getItem(key)) return true;
    }
  } catch {
    // Unreadable storage is treated as unknown by the logout queue check.
  }
  return false;
}

export function savedPlacesConflictsKey(userId: number, carId: number) {
  return `${savedPlacesKey(userId, carId)}:conflicts`;
}

export function loadSavedPlaceConflicts(userId: number, carId: number): SavedPlaceConflict[] {
  if (!validScope(userId, carId)) return [];
  try {
    const raw = window.localStorage.getItem(savedPlacesConflictsKey(userId, carId));
    if (!raw) return [];
    return parseSavedPlaceConflicts(JSON.parse(raw)) ?? [];
  } catch {
    return [];
  }
}

export function saveSavedPlaceConflicts(userId: number, carId: number, conflicts: readonly SavedPlaceConflict[]): boolean {
  if (!validScope(userId, carId)) return false;
  const parsed = savedPlaceConflictsSchema.safeParse(conflicts);
  if (!parsed.success) return false;
  try {
    const storage = window.localStorage;
    const key = savedPlacesConflictsKey(userId, carId);
    if (parsed.data.length) storage.setItem(key, JSON.stringify(parsed.data));
    else storage.removeItem(key);
    notifyChanged();
    return true;
  } catch {
    return false;
  }
}

export function clearSavedPlaceConflicts(userId: number, carId: number) {
  try {
    window.localStorage.removeItem(savedPlacesConflictsKey(userId, carId));
    notifyChanged();
  } catch {
    // The browser may deny access to storage.
  }
}

export function hasUnresolvedSavedPlaceConflicts() {
  try {
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(SAVED_PLACES_STORAGE_PREFIX) && key.endsWith(":conflicts") && storage.getItem(key)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function validScope(userId: number, carId: number) {
  return Number.isSafeInteger(userId) && userId > 0 && Number.isSafeInteger(carId) && carId > 0;
}

function notifyChanged() {
  window.dispatchEvent(new Event(SAVED_PLACES_CHANGED));
}

export function loadSavedPlaces(userId: number, carId: number): SavedPlace[] {
  if (!validScope(userId, carId)) return [];
  try {
    const raw = window.localStorage.getItem(savedPlacesKey(userId, carId));
    if (!raw) return [];
    const parsed = savedPlacesSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    const seen = new Set<string>();
    return parsed.data.filter(place => {
      if (seen.has(place.id)) return false;
      seen.add(place.id);
      return true;
    });
  } catch {
    return [];
  }
}

export function saveSavedPlaces(userId: number, carId: number, places: readonly SavedPlace[]): boolean {
  if (!validScope(userId, carId)) return false;
  const parsed = savedPlacesSchema.safeParse(places);
  if (!parsed.success) return false;
  try {
    const storage = window.localStorage;
    const key = savedPlacesKey(userId, carId);
    if (parsed.data.length) storage.setItem(key, JSON.stringify(parsed.data));
    else storage.removeItem(key);
    notifyChanged();
    return true;
  } catch {
    return false;
  }
}

export function clearSavedPlacesForUser(userId: number) {
  try {
    const storage = window.localStorage;
    const start = `${SAVED_PLACES_STORAGE_PREFIX}${userId}:`;
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (key?.startsWith(start)) storage.removeItem(key);
    }
  } catch {
    // The browser may deny access to storage.
  }
}

export function observeSavedPlaces(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith(SAVED_PLACES_STORAGE_PREFIX)) refresh();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(SAVED_PLACES_CHANGED, refresh);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(SAVED_PLACES_CHANGED, refresh);
  };
}

export function createSavedPlace(input: SavedPlaceInput, now = Date.now()): SavedPlace {
  return savedPlaceSchema.parse({
    id: generateIdempotencyKey(),
    name: input.name,
    category: input.category,
    address: input.address ?? "",
    note: input.note ?? "",
    latitude: input.latitude === null ? null : roundSavedPlaceCoordinate(input.latitude),
    longitude: input.longitude === null ? null : roundSavedPlaceCoordinate(input.longitude),
    favorite: input.favorite ?? false,
    expenseIds: [],
    serviceLogIds: [],
    ...(input.parking ? { parking: input.parking } : {}),
    createdAt: now,
    updatedAt: now,
  });
}

export function updateSavedPlace(place: SavedPlace, input: SavedPlaceInput, now = Date.now()): SavedPlace {
  const { parking: existingParking, ...rest } = place;
  const parking = input.category === "parking" ? (input.parking ?? existingParking) : undefined;
  return savedPlaceSchema.parse({
    ...rest,
    name: input.name,
    category: input.category,
    address: input.address ?? "",
    note: input.note ?? "",
    latitude: input.latitude === null ? null : roundSavedPlaceCoordinate(input.latitude),
    longitude: input.longitude === null ? null : roundSavedPlaceCoordinate(input.longitude),
    favorite: input.favorite ?? place.favorite,
    ...(parking ? { parking } : {}),
    updatedAt: now,
  });
}

export function savedPlaceFromParking(session: ParkingPlaceSource, name?: string, now = Date.now()): SavedPlace {
  if (session.latitude === null || session.longitude === null) {
    throw new Error("Parking session has no coordinates");
  }
  const fallback = session.spotNote.trim() || session.zoneCode.trim() || t("saved-places.parkingPlace");
  return createSavedPlace({
    name: name?.trim() || fallback,
    category: "parking",
    latitude: session.latitude,
    longitude: session.longitude,
    parking: {
      cityCode: session.cityCode,
      zoneCode: session.zoneCode,
      hourlyRateKopecks: session.hourlyRateKopecks,
    },
  }, now);
}

type PlacePoint = { latitude: number; longitude: number };

export function hasSavedPlacePoint(place: SavedPlace): place is SavedPlace & PlacePoint {
  return place.latitude !== null && place.longitude !== null;
}

export function sameSavedPlaceCoordinates(
  a: Pick<SavedPlace, "latitude" | "longitude">,
  b: PlacePoint,
) {
  return a.latitude !== null && a.longitude !== null &&
    roundSavedPlaceCoordinate(a.latitude) === roundSavedPlaceCoordinate(b.latitude) &&
    roundSavedPlaceCoordinate(a.longitude) === roundSavedPlaceCoordinate(b.longitude);
}

export interface SavedPlaceFilterState {
  category: SavedPlaceFilter;
  favoritesOnly: boolean;
}

export function filterSavedPlaces(places: readonly SavedPlace[], filter: SavedPlaceFilterState): SavedPlace[] {
  return places
    .filter(place => (filter.category === "all" || place.category === filter.category) &&
      (!filter.favoritesOnly || place.favorite))
    .sort((left, right) => Number(right.favorite) - Number(left.favorite) ||
      right.updatedAt - left.updatedAt ||
      left.name.localeCompare(right.name, "ru") ||
      left.id.localeCompare(right.id));
}

export function savedPlaceDirections(place: PlacePoint) {
  return {
    yandex: `https://yandex.ru/maps/?rtext=~${place.latitude},${place.longitude}&rtt=auto`,
    twoGis: `https://2gis.ru/geo/${place.longitude},${place.latitude}`,
  };
}

export type SavedPlaceVisit =
  | { kind: "expense"; expense: Expense }
  | { kind: "service"; log: ServiceLog };

export interface SavedPlacePrice {
  kind: "fuelPerLiter" | "amount";
  kopecks: number;
  date: string;
  datePrecision?: DatePrecision;
}

function activeExpense(expense: Expense) {
  return !expense.isRefund && expense.refundOfExpenseId == null;
}

function visitDate(visit: SavedPlaceVisit) {
  return visit.kind === "expense" ? visit.expense.date : visit.log.doneDate;
}

function visitId(visit: SavedPlaceVisit) {
  return visit.kind === "expense" ? visit.expense.id : visit.log.id;
}

export function fuelPricePerLiterKopecks(expense: Expense): number | null {
  if (expense.category !== "fuel" || !activeExpense(expense)) return null;
  if (!(expense.liters && expense.liters > 0) || !(expense.amountKopecks > 0)) return null;
  return Math.round(expense.amountKopecks / expense.liters);
}

export function buildSavedPlaceHistory(
  place: Pick<SavedPlace, "expenseIds" | "serviceLogIds">,
  expenses: readonly Expense[],
  serviceLogs: readonly ServiceLog[],
): SavedPlaceVisit[] {
  const expenseIds = new Set(place.expenseIds);
  const logIds = new Set(place.serviceLogIds);
  const visits: SavedPlaceVisit[] = [];
  for (const expense of expenses) {
    if (expenseIds.has(expense.id) && activeExpense(expense)) visits.push({ kind: "expense", expense });
  }
  for (const log of serviceLogs) {
    if (logIds.has(log.id)) visits.push({ kind: "service", log });
  }
  return visits.sort((left, right) =>
    visitDate(right).localeCompare(visitDate(left)) || visitId(right) - visitId(left));
}

export function lastSavedPlacePrice(visits: readonly SavedPlaceVisit[]): SavedPlacePrice | null {
  for (const visit of visits) {
    if (visit.kind === "expense") {
      const price = fuelPricePerLiterKopecks(visit.expense);
      if (price !== null) {
        return {
          kind: "fuelPerLiter", kopecks: price, date: visit.expense.date,
          ...(visit.expense.datePrecision ? { datePrecision: visit.expense.datePrecision } : {}),
        };
      }
      if (visit.expense.amountKopecks > 0) {
        return {
          kind: "amount", kopecks: visit.expense.amountKopecks, date: visit.expense.date,
          ...(visit.expense.datePrecision ? { datePrecision: visit.expense.datePrecision } : {}),
        };
      }
    } else if (visit.log.amountKopecks != null && visit.log.amountKopecks > 0) {
      return { kind: "amount", kopecks: visit.log.amountKopecks, date: visit.log.doneDate };
    }
  }
  return null;
}

function normalizePlaceText(text: string) {
  return text.toLocaleLowerCase("ru").replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function significantPlaceTokens(place: Pick<SavedPlace, "name" | "address">) {
  return normalizePlaceText(`${place.name} ${place.address}`)
    .split(" ")
    .filter(token => token.length >= 3);
}

function textMatchesPlace(place: Pick<SavedPlace, "name" | "address">, text: string) {
  const normalized = normalizePlaceText(text);
  if (!normalized) return false;
  const name = normalizePlaceText(place.name);
  if (name.length >= 3 && normalized.includes(name)) return true;
  const tokens = new Set(normalized.split(" "));
  return significantPlaceTokens(place).some(token => tokens.has(token));
}

function expenseText(expense: Expense) {
  return [expense.comment, expense.subcategory ?? "", ...(expense.lineItems ?? []).map(item => item.name)].join(" ");
}

function serviceLogText(log: ServiceLog) {
  return `${log.title} ${log.comment}`;
}

export type SavedPlaceSuggestion =
  | { kind: "expense"; expense: Expense; matchedBy: "brand" | "name" }
  | { kind: "service"; log: ServiceLog; matchedBy: "name" };

function suggestionDate(suggestion: SavedPlaceSuggestion) {
  return suggestion.kind === "expense" ? suggestion.expense.date : suggestion.log.doneDate;
}

function suggestionId(suggestion: SavedPlaceSuggestion) {
  return suggestion.kind === "expense" ? suggestion.expense.id : suggestion.log.id;
}

type SavedPlaceLinkIDs = Pick<SavedPlace, "expenseIds" | "serviceLogIds">;
type SavedPlaceLinkTarget = SavedPlaceLinkIDs & Pick<SavedPlace, "category" | "dismissedExpenseIds" | "dismissedServiceLogIds">;

function excludedSavedPlaceLinks(place: SavedPlaceLinkTarget, places: readonly SavedPlaceLinkIDs[]) {
  const expenses = new Set(place.dismissedExpenseIds);
  const logs = new Set(place.dismissedServiceLogIds);
  for (const pin of [place, ...places]) {
    for (const id of pin.expenseIds) expenses.add(id);
    for (const id of pin.serviceLogIds) logs.add(id);
  }
  return { expenses, logs };
}

export function suggestSavedPlaceLinks(
  place: SavedPlaceLinkTarget & Pick<SavedPlace, "name" | "address" | "note">,
  expenses: readonly Expense[],
  serviceLogs: readonly ServiceLog[],
  places: readonly SavedPlaceLinkIDs[],
): SavedPlaceSuggestion[] {
  const excluded = excludedSavedPlaceLinks(place, places);
  const brand = detectFuelStationBrand(`${place.name} ${place.address} ${place.note}`);
  const suggestions: SavedPlaceSuggestion[] = [];
  if (place.category === "fuel") {
    for (const expense of expenses) {
      if (expense.category !== "fuel" || !activeExpense(expense) || excluded.expenses.has(expense.id)) continue;
      if (brand && parseFuelStationBrand(expense) === brand) {
        suggestions.push({ kind: "expense", expense, matchedBy: "brand" });
      } else if (textMatchesPlace(place, expenseText(expense))) {
        suggestions.push({ kind: "expense", expense, matchedBy: "name" });
      }
    }
  } else if (place.category === "service") {
    for (const log of serviceLogs) {
      if (excluded.logs.has(log.id)) continue;
      if (textMatchesPlace(place, serviceLogText(log))) suggestions.push({ kind: "service", log, matchedBy: "name" });
    }
    for (const expense of expenses) {
      if (expense.category !== "service" || !activeExpense(expense) || excluded.expenses.has(expense.id)) continue;
      if (textMatchesPlace(place, expenseText(expense))) suggestions.push({ kind: "expense", expense, matchedBy: "name" });
    }
  } else {
    for (const expense of expenses) {
      if (expense.category !== "parking" || !activeExpense(expense) || excluded.expenses.has(expense.id)) continue;
      if (textMatchesPlace(place, expenseText(expense))) suggestions.push({ kind: "expense", expense, matchedBy: "name" });
    }
  }
  return suggestions.sort((left, right) =>
    suggestionDate(right).localeCompare(suggestionDate(left)) || suggestionId(right) - suggestionId(left));
}

export type SavedPlaceRecordCandidate =
  | { kind: "expense"; expense: Expense }
  | { kind: "service"; log: ServiceLog };

export function savedPlaceLinkCandidates(
  place: SavedPlaceLinkTarget,
  expenses: readonly Expense[],
  serviceLogs: readonly ServiceLog[],
  places: readonly SavedPlaceLinkIDs[],
): SavedPlaceRecordCandidate[] {
  const excluded = excludedSavedPlaceLinks(place, places);
  const candidates: SavedPlaceRecordCandidate[] = [];
  for (const expense of expenses) {
    if (expense.category !== place.category || !activeExpense(expense) || excluded.expenses.has(expense.id)) continue;
    candidates.push({ kind: "expense", expense });
  }
  if (place.category === "service") {
    for (const log of serviceLogs) {
      if (!excluded.logs.has(log.id)) candidates.push({ kind: "service", log });
    }
  }
  return candidates.sort((left, right) => {
    const leftDate = left.kind === "expense" ? left.expense.date : left.log.doneDate;
    const rightDate = right.kind === "expense" ? right.expense.date : right.log.doneDate;
    const leftId = left.kind === "expense" ? left.expense.id : left.log.id;
    const rightId = right.kind === "expense" ? right.expense.id : right.log.id;
    return rightDate.localeCompare(leftDate) || rightId - leftId;
  });
}

export function withSavedPlaceFavorite(place: SavedPlace, favorite: boolean, now = Date.now()): SavedPlace {
  return savedPlaceSchema.parse({ ...place, favorite, updatedAt: now });
}

export function withSavedPlaceDismissal(place: SavedPlace, kind: "expense" | "service", id: number, now = Date.now()): SavedPlace | null {
  const key = kind === "expense" ? "dismissedExpenseIds" : "dismissedServiceLogIds";
  const ids = new Set(place[key]);
  ids.add(id);
  const updated = savedPlaceSchema.safeParse({ ...place, [key]: [...ids], updatedAt: now });
  return updated.success ? updated.data : null;
}

export function withSavedPlaceLink(
  place: SavedPlace,
  kind: "expense" | "service",
  id: number,
  linked: boolean,
  now = Date.now(),
): SavedPlace {
  if (kind === "expense") {
    const next = linked ? (place.expenseIds.includes(id) ? place.expenseIds : [...place.expenseIds, id])
      : place.expenseIds.filter(value => value !== id);
    if (next.length === place.expenseIds.length && linked) return place;
    return savedPlaceSchema.parse({ ...place, expenseIds: next, updatedAt: now });
  }
  const next = linked ? (place.serviceLogIds.includes(id) ? place.serviceLogIds : [...place.serviceLogIds, id])
    : place.serviceLogIds.filter(value => value !== id);
  if (next.length === place.serviceLogIds.length && linked) return place;
  return savedPlaceSchema.parse({ ...place, serviceLogIds: next, updatedAt: now });
}

export function savedPlaceCategoryLabel(category: SavedPlaceCategory) {
  switch (category) {
    case "fuel": return t("saved-places.fuel");
    case "service": return t("saved-places.service");
    case "parking": return t("saved-places.parking");
  }
}
