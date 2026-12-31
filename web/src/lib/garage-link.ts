import type { CarOption } from "@shared/types";
import { isValidIsoDate } from "./date.ts";
import { parseMaintenanceDeepLink } from "./maintenance-format.ts";

export type GarageDeepLinkAction =
  | "setup"
  | "calendar"
  | "receipt"
  | "estimate"
  | "forecast"
  | "order"
  | "bank"
  | "maintenance_plan"
  | "parking"
  | "passport"
  | "tires"
  | "tour"
  | "fuel"
  | "expense"
  | "mileage";

export type GarageDeepLink = {
  carId: number | null | undefined;
  notification?: string;
} & (
  | { tab: "maintenance"; itemId: number | null; symptoms?: boolean; action?: "maintenance_plan" }
  | { tab: "expenses"; bank: true; month?: string }
  | { tab: "journal"; expenseId: number | null }
  | { tab: null; estimateId?: number; action?: Exclude<GarageDeepLinkAction, "bank" | "maintenance_plan"> }
);

const VALID_ACTIONS = new Set<GarageDeepLinkAction>([
  "setup",
  "calendar",
  "receipt",
  "estimate",
  "forecast",
  "order",
  "bank",
  "maintenance_plan",
  "parking",
  "passport",
  "tires",
  "tour",
  "fuel",
  "expense",
  "mileage",
]);

const BOT_USERNAME_RE = /^[A-Za-z0-9_]{3,64}$/;

function parseId(raw: string | null | undefined): number | null {
  const id = /^[1-9]\d*$/.test(raw ?? "") ? Number(raw) : NaN;
  return Number.isSafeInteger(id) ? id : null;
}

function parseAction(raw: string | null | undefined): GarageDeepLinkAction | null {
  if (!raw) return null;
  return VALID_ACTIONS.has(raw as GarageDeepLinkAction) ? (raw as GarageDeepLinkAction) : null;
}

function normalizeActionLink(
  carId: number | null | undefined,
  action: GarageDeepLinkAction,
  month: string | null = null,
): GarageDeepLink {
  if (action === "bank") {
    if (month === null) return { carId, tab: "expenses", bank: true };
    if (isValidIsoDate(month + "-01")) return { carId, tab: "expenses", bank: true, month };
    return { carId, tab: null };
  }
  if (action === "maintenance_plan") {
    return { carId, tab: "maintenance", itemId: null, action: "maintenance_plan" };
  }
  return { carId, tab: null, action };
}

export function parseGarageDeepLink(
  search: string,
  startParam?: string | null,
): GarageDeepLink | null {
  const params = new URLSearchParams(search);
  const carId = params.has("car") ? parseId(params.get("car")) : undefined;
  const tab = params.get("tab");
  const notification = params.get("notification");
  const retained = carId && notification && /^[A-Z2-7]{26,64}$/.test(notification) ? { notification } : {};
  const rawAction = params.get("action");
  const queryAction = parseAction(rawAction) ?? (tab === "maintenance" && rawAction === "plan" ? "maintenance_plan" : null);

  if (tab === "expenses" && params.get("bank") === "1") {
    const month = params.get("month");
    if (month === null) return { carId, tab, bank: true, ...retained };
    if (isValidIsoDate(month + "-01")) return { carId, tab, bank: true, month, ...retained };
    return { carId, tab: null };
  }
  if (tab === "maintenance") {
    if (params.get("symptoms") === "1") return { carId, tab, itemId: null, symptoms: true };
    if (queryAction === "maintenance_plan") {
      return { carId, tab: "maintenance", itemId: null, action: "maintenance_plan", ...retained };
    }
    const maintenance = parseMaintenanceDeepLink(search);
    if (maintenance) return { carId, ...maintenance, ...retained };
  }
  if (queryAction === "estimate" && carId && params.has("estimateId")) {
    const estimateId = parseId(params.get("estimateId"));
    if (estimateId) return { carId, tab: null, action: "estimate", estimateId, ...retained };
  }
  if (queryAction !== null) {
    return { ...normalizeActionLink(carId, queryAction, params.get("month")), ...retained };
  }
  const telegramExpense = /^expense_([1-9]\d*)$/.exec(startParam ?? "")?.[1];
  if (tab === "journal" || telegramExpense !== undefined) {
    return { carId, tab: "journal", expenseId: parseId(tab === "journal" ? params.get("expense") : telegramExpense) };
  }
  const maintenance = parseMaintenanceDeepLink(search, startParam);
  if (maintenance) return { carId, ...maintenance, ...retained };

  const carActionMatch = /^car_([1-9]\d*)_([a-z_]+)$/.exec(startParam ?? "");
  if (carActionMatch) {
    const parsedCarId = parseId(carActionMatch[1]);
    const parsedAction = parseAction(carActionMatch[2]);
    if (parsedCarId !== null && parsedAction !== null) {
      return { ...normalizeActionLink(carId !== undefined ? carId : parsedCarId, parsedAction, params.get("month")), ...retained };
    }
  }

  const startAction = parseAction(startParam);
  if (startAction !== null) {
    return { ...normalizeActionLink(carId, startAction, params.get("month")), ...retained };
  }

  return carId === undefined ? null : { carId, tab: null };
}

export function buildBotDeepLink(
  botUsername: string | undefined,
  payload: "receipt" | "order" | "bank" | "setup" | "start",
  carId?: number,
): string | null {
  if (!botUsername || !BOT_USERNAME_RE.test(botUsername)) {
    return null;
  }
  if (payload === "start") {
    return `https://t.me/${botUsername}`;
  }
  if (payload === "receipt" && carId !== undefined) {
    if (!Number.isSafeInteger(carId) || carId <= 0) return null;
    return `https://t.me/${botUsername}?start=car_${carId}_receipt`;
  }
  return `https://t.me/${botUsername}?start=${payload}`;
}

export function buildWebDeepLink(
  origin: string,
  carId: number | null,
  action: GarageDeepLinkAction,
): string {
  const base = origin.replace(/\/+$/, "");
  const params = new URLSearchParams();
  if (carId !== null && Number.isSafeInteger(carId) && carId > 0) {
    params.set("car", String(carId));
  }
  params.set("action", action);
  return `${base}/?${params.toString()}`;
}

export const rememberedCarPrefix = "checkin:car:";
const rememberedCarKey = (userId: number) => `${rememberedCarPrefix}${userId}`;

export function loadRememberedCar(userId: number): number | null {
  try {
    return parseId(window.localStorage.getItem(rememberedCarKey(userId)));
  } catch {
    return null;
  }
}

export function saveRememberedCar(userId: number, carId: number) {
  try {
    window.localStorage.setItem(rememberedCarKey(userId), String(carId));
  } catch {
    // Car selection remains available without local storage.
  }
}

export function forgetRememberedCar(userId: number) {
  try {
    window.localStorage.removeItem(rememberedCarKey(userId));
  } catch {
    // Embedded browsers may block storage.
  }
}

export function setGarageURL(carId: number | null) {
  const url = new URL(window.location.href);
  if (carId === null) url.searchParams.delete("car");
  else url.searchParams.set("car", String(carId));
  for (const key of ["tab", "item", "expense", "symptoms", "bank", "month", "notification", "action", "estimateId"]) url.searchParams.delete(key);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}

export function initialCar(cars: CarOption[], link: GarageDeepLink | null, rememberedId: number | null) {
  const linkedCar = link?.carId == null ? undefined : cars.find(car => car.id === link.carId);
  const activeCars = cars.filter(car => car.archivedAt === null);
  const selected = linkedCar ?? activeCars.find(car => car.id === rememberedId) ?? activeCars[0];
  return { linkedCar, activeCars, selected };
}
