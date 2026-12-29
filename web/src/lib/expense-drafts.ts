import { isCurrency } from "./exchange.ts";
import { z } from "zod";
import { CATEGORIES } from "./categories.ts";
import { isValidIsoDate } from "./date.ts";
import { createEmptyDraft, validateExpenseDraft, type ExpenseDraft } from "./draft.ts";

export const DRAFT_TTL = 30 * 60_000;
export const expenseDraftKeyPrefix = "checkin:expense:add:";
export const expenseDraftPreferencePrefix = "checkin:expense-drafts:";
const preference = (userId: number) => `${expenseDraftPreferencePrefix}${userId}`;
const changed = "checkin:expense-drafts-changed";

export interface DraftScope {
  userId: number;
  carId: number;
  currency?: string;
}

// Keep unfinished decimals and grouping spaces, never arbitrary pasted text.
const numberInput = z.string().max(32).regex(/^[0-9.,_ \u00a0\u202f]*$/)
  .refine(value => /^\d{0,10}([.,]\d{0,3})?$/.test(value.replace(/[\s_]/g, "")));
const id = z.int().positive();
// The current form has no separate fuel type field. Only a standalone grade
// in the note can be represented without persisting free text.
const grade = z.enum(["АИ-80", "АИ-92", "АИ-95", "АИ-98", "АИ-100", "ДТ", "Дизель", "Газ", "Пропан", "Метан"]);
const category = z.enum(CATEGORIES.map(item => item.id));
const schema = z.strictObject({
  version: z.literal(1),
  userId: id,
  carId: id,
  currency: z.string().refine((value): boolean => isCurrency(value)).optional(),
  idempotencyKey: z.uuidv4(),
  initialCategory: category,
  updatedAt: z.int().nonnegative(),
  templateId: id.nullable(),
  tripId: z.int().nonnegative().optional(),
  inboundDraftId: id.optional(),
  status: z.enum(["editing", "retry", "check"]),
  fields: z.strictObject({
    category,
    date: z.string().refine(value => value === "" || isValidIsoDate(value)),
    amountInput: numberInput,
    exchange: z.strictObject({
      currency: z.string().refine((value): boolean => isCurrency(value)), amountMinor: z.int().positive().max(1e10), rateMicros: z.int().positive().lt(1e14),
    }).optional(),
    litersInput: numberInput,
    fuelPriceInput: numberInput.nullable(),
    gallons: z.strictObject({ unit: z.enum(["us", "uk"]), quantity: z.number().nonnegative().max(10000).optional() }).optional(),
    odometerInput: numberInput.refine(value => /^\d{0,7}$/.test(value.replace(/\s/g, ""))),
    isFullTank: z.boolean(),
    tankStatus: z.literal("unknown").optional(),
    missedPrevious: z.boolean(),
    fuelType: grade.nullable(),
    source: z.enum(["manual", "qr", "photo", "voice", "sber", "tbank", "alfa", "vtb", "ozon", "yandex_pay", "raiffeisen", "notice", "bank"]),
    ofdFiscalKey: z.string().min(1).max(120).optional(),
  }),
});

export type StoredExpenseDraft = z.infer<typeof schema>;

function storageKey({ userId, carId, idempotencyKey }: DraftScope & { idempotencyKey: string }) {
  return `${expenseDraftKeyPrefix}${userId}:${carId}:${idempotencyKey}`;
}

export function draftFields(draft: ExpenseDraft): StoredExpenseDraft["fields"] {
  const fuel = draft.category === "fuel";
  const fuelType = fuel && draft.comment ? grade.safeParse(draft.comment.trim()).data ?? null : null;
  return {
    category: draft.category,
    date: draft.date,
    amountInput: draft.amountInput,
    ...(draft.exchange && { exchange: draft.exchange }),
    litersInput: fuel ? draft.litersInput : "",
    fuelPriceInput: fuel ? draft.fuelPriceInput : null,
    ...(fuel && draft.gallons && { gallons: draft.gallons }),
    isFullTank: fuel ? draft.isFullTank : true,
    ...(fuel && !draft.isFullTank && draft.tankStatus && { tankStatus: draft.tankStatus }),
    missedPrevious: fuel && draft.missedPrevious,
    odometerInput: draft.odometerInput,
    fuelType,
    source: draft.source,
    ...(draft.ofdFiscalKey && { ofdFiscalKey: draft.ofdFiscalKey }),
  };
}

export function restoreFields({ fields }: StoredExpenseDraft): ExpenseDraft {
  const { fuelType, ...inputs } = fields;
  return { ...inputs, comment: fuelType ?? "" };
}

export function hasDraftInput(draft: ExpenseDraft, defaults: ExpenseDraft = createEmptyDraft()) {
  const fields = draftFields(draft);
  return Boolean(fields.amountInput.trim() || fields.litersInput.trim() || fields.fuelPriceInput?.trim() ||
    fields.odometerInput.trim() || fields.fuelType || fields.category !== defaults.category ||
    (fields.date && fields.date !== defaults.date) || !fields.isFullTank || fields.missedPrevious);
}

export function draftConsent(userId: number): boolean | null {
  try {
    return window.localStorage.getItem(preference(userId)) === "1";
  } catch {
    return null;
  }
}

function keys(start: string) {
  const storage = window.localStorage;
  const found: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(start)) found.push(key);
  }
  return found;
}

function notify() {
  window.dispatchEvent(new Event(changed));
}

export function setDraftConsent(userId: number, enabled: boolean) {
  try {
    const storage = window.localStorage;
    if (enabled) {
      storage.setItem(preference(userId), "1");
    } else {
      storage.removeItem(preference(userId));
      for (const key of keys(`${expenseDraftKeyPrefix}${userId}:`)) storage.removeItem(key);
    }
    notify();
    return true;
  } catch {
    return false;
  }
}

function parse(value: string | StoredExpenseDraft, key: string, now: number): StoredExpenseDraft | null {
  try {
    const parsed = schema.safeParse(typeof value === "string" ? JSON.parse(value) : value);
    if (!parsed.success) return null;
    const entry = parsed.data;
    const age = now - entry.updatedAt;
    if (storageKey(entry) !== key || age < 0 || age >= DRAFT_TTL) return null;
    const fields = entry.fields;
    if (fields.category !== "fuel" && (fields.fuelType || fields.gallons || fields.litersInput || fields.fuelPriceInput !== null ||
      !fields.isFullTank || fields.missedPrevious)) return null;
    if (entry.status === "retry" && !validateExpenseDraft(restoreFields(entry), entry.currency ?? "RUB").ok) return null;
    return entry;
  } catch {
    return null;
  }
}

function scan(start: string): StoredExpenseDraft[] {
  try {
    const now = Date.now();
    const entries: StoredExpenseDraft[] = [];
    for (const key of keys(start)) {
      const raw = window.localStorage.getItem(key);
      if (raw === null) continue;
      const entry = parse(raw, key, now);
      if (entry && draftConsent(entry.userId)) entries.push(entry);
      else window.localStorage.removeItem(key);
    }
    return entries;
  } catch {
    return [];
  }
}

export function loadExpenseDrafts(scope: DraftScope): StoredExpenseDraft[] {
  if (!draftConsent(scope.userId)) return [];
  return scan(`${expenseDraftKeyPrefix}${scope.userId}:${scope.carId}:`)
    .filter(entry => (entry.currency ?? "RUB") === (scope.currency ?? "RUB"))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function removeExpenseDraft(entry: StoredExpenseDraft) {
  try {
    window.localStorage.removeItem(storageKey(entry));
    notify();
    return true;
  } catch {
    return false;
  }
}

export function saveExpenseDraft(entry: StoredExpenseDraft, previous?: StoredExpenseDraft) {
  if (!draftConsent(entry.userId)) return null;
  try {
    const key = storageKey(entry);
    const storage = window.localStorage;
    const raw = storage.getItem(key);
    // A delayed edit cannot resurrect a purchase deleted or submitted elsewhere.
    if (previous ? raw !== JSON.stringify(previous) : raw !== null) return null;
    const validated = parse(entry, key, Date.now());
    if (!validated) return null;
    storage.setItem(key, JSON.stringify(validated));
    notify();
    return validated;
  } catch {
    return null;
  }
}

export function observeExpenseDrafts(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith("checkin:expense")) refresh();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(changed, refresh);
  window.addEventListener("pageshow", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(changed, refresh);
    window.removeEventListener("pageshow", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

// A closed WebView cannot run a timer. Sweep on startup and foreground as well,
// including cars that aren't currently selected.
export function watchDraftExpiry() {
  let timer: number | undefined;
  function sweep() {
    window.clearTimeout(timer);
    const next = scan(expenseDraftKeyPrefix).reduce((min, entry) => Math.min(min, entry.updatedAt + DRAFT_TTL), Infinity);
    if (Number.isFinite(next)) timer = window.setTimeout(notify, Math.max(0, next - Date.now()));
  }
  sweep();
  const unsubscribe = observeExpenseDrafts(sweep);
  return () => {
    window.clearTimeout(timer);
    unsubscribe();
  };
}
