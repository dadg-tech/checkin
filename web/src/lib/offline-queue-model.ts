import { t } from "./i18n.ts";
import { convertedMinor, isCurrency } from "./exchange.ts";
import type {
  CreateExpenseRequest,
  CreateOdometerRequest,
  ExpenseCategory,
  SavedPlace,
  ServiceZone,
} from "@shared/types";
import { isValidIsoDate } from "./date.ts";
import { parseSavedPlaces } from "./saved-places.ts";
import { isNonNegInt, isPosInt } from "./runtime-guards.ts";

export type OfflineExpenseKind = "fuel" | "expense";

export interface OfflineSymptomBody {
  note: string;
  date: string;
  odometerKm: number | null;
  zones: ServiceZone[];
}

export type OfflineQueuePayload =
  | { kind: "fuel"; body: CreateExpenseRequest }
  | { kind: "expense"; body: CreateExpenseRequest }
  | { kind: "odometer"; body: CreateOdometerRequest }
  | ({ kind: "symptom" } & OfflineSymptomBody)
  | { kind: "savedPlaces"; places: SavedPlace[]; basePlaces?: SavedPlace[]; revision: number };

export type OfflineQueueState =
  | { status: "pending"; attempts: number; nextAttemptAt: number; lastError?: string }
  | { status: "failed"; code: string; message: string; httpStatus?: number; failedAt: number }
  | { status: "synced"; syncedAt: number; resultId?: number };

export interface OfflineOperation {
  seq: number;
  /** UUID v4 sent as the Idempotency-Key for every retry of this operation. */
  id: string;
  userId: number;
  carId: number;
  carName: string;
  createdAt: number;
  date: string;
  payload: OfflineQueuePayload;
  state: OfflineQueueState;
}

export type NewOfflineOperation = Omit<OfflineOperation, "seq">;

type RecordObj = Record<string, unknown>;

const EXPENSE_CATEGORIES = new Set(["fuel", "service", "wash", "parking", "insurance", "tires", "other"]);
const ENTRY_SOURCES = new Set(["manual", "qr", "photo", "voice"]);
const SERVICE_ZONES = new Set(["engine", "transmission", "front", "rear", "brakes", "wheels", "body", "electrical"]);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EXPENSE_BODY_KEYS = new Set([
  "ledgerCurrency", "exchange", "category", "amountKopecks", "date", "liters", "odometerKm",
  "isFullTank", "tankStatus", "missedPrevious", "comment", "source", "templateId", "expectedServicePayments", "tripId", "ofdFiscalKey", "inboundDraftId",
]);
const ODOMETER_BODY_KEYS = new Set(["odometerKm", "recordedDate"]);
const BODY_PAYLOAD_KEYS = new Set(["kind", "body"]);
const SYMPTOM_PAYLOAD_KEYS = new Set(["kind", "note", "date", "odometerKm", "zones"]);
const SAVED_PLACES_PAYLOAD_KEYS = new Set(["kind", "places", "basePlaces", "revision"]);
const PENDING_STATE_KEYS = new Set(["status", "attempts", "nextAttemptAt", "lastError"]);
const FAILED_STATE_KEYS = new Set(["status", "code", "message", "httpStatus", "failedAt"]);
const SYNCED_STATE_KEYS = new Set(["status", "syncedAt", "resultId"]);
const OPERATION_KEYS = new Set(["seq", "id", "userId", "carId", "carName", "createdAt", "date", "payload", "state"]);

function isStrictRecord(v: unknown, allowed: Set<string>): v is RecordObj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  for (const key of Object.keys(v)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}
function isSafeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}
function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && isValidIsoDate(v);
}

function parseExpenseBody(raw: unknown): CreateExpenseRequest | null {
  if (!isStrictRecord(raw, EXPENSE_BODY_KEYS)) return null;
  if (typeof raw.category !== "string" || !EXPENSE_CATEGORIES.has(raw.category)) return null;
  if (!isPosInt(raw.amountKopecks)) return null;
  if (raw.ledgerCurrency !== undefined && !isCurrency(raw.ledgerCurrency)) return null;
  let exchange: CreateExpenseRequest["exchange"];
  if (raw.exchange !== undefined) {
    const x = raw.exchange;
    if (!isStrictRecord(x, new Set(["currency", "amountMinor", "rateMicros"])) ||
        !isCurrency(x.currency) || !isPosInt(x.amountMinor) || !isPosInt(x.rateMicros) ||
        x.currency === (raw.ledgerCurrency ?? "RUB")) return null;
    exchange = { currency: x.currency, amountMinor: x.amountMinor, rateMicros: x.rateMicros };
    if (convertedMinor(exchange) !== raw.amountKopecks) return null;
  }
  if (raw.date !== undefined && !isIsoDate(raw.date)) return null;
  if (raw.liters !== undefined && raw.liters !== null && (typeof raw.liters !== "number" || !Number.isFinite(raw.liters) || raw.liters <= 0)) return null;
  if (raw.odometerKm !== undefined && raw.odometerKm !== null && !isPosInt(raw.odometerKm)) return null;
  if (raw.isFullTank !== undefined && typeof raw.isFullTank !== "boolean") return null;
  if (raw.tankStatus !== undefined && (raw.tankStatus !== "unknown" || raw.category !== "fuel" || raw.isFullTank === true)) return null;
  if (raw.missedPrevious !== undefined && typeof raw.missedPrevious !== "boolean") return null;
  if (raw.comment !== undefined && (typeof raw.comment !== "string" || Array.from(raw.comment).length > 500)) return null;
  if (raw.source !== undefined && (typeof raw.source !== "string" || !ENTRY_SOURCES.has(raw.source))) return null;
  if (raw.ofdFiscalKey !== undefined && (typeof raw.ofdFiscalKey !== "string" || raw.ofdFiscalKey.length > 120)) return null;
  if (raw.inboundDraftId !== undefined && !isPosInt(raw.inboundDraftId)) return null;
  if (raw.tripId !== undefined && !isNonNegInt(raw.tripId)) return null;
  if (raw.templateId !== undefined && raw.templateId !== null && !isPosInt(raw.templateId)) return null;
  if (raw.expectedServicePayments !== undefined && !isNonNegInt(raw.expectedServicePayments)) return null;

  return {
    category: raw.category as ExpenseCategory,
    amountKopecks: raw.amountKopecks,
    ...(raw.ledgerCurrency && { ledgerCurrency: raw.ledgerCurrency }),
    ...(exchange && { exchange }),
    ...(raw.date !== undefined ? { date: raw.date } : {}),
    ...(raw.liters !== undefined ? { liters: raw.liters as number | null } : {}),
    ...(raw.odometerKm !== undefined ? { odometerKm: raw.odometerKm as number | null } : {}),
    ...(raw.isFullTank !== undefined ? { isFullTank: raw.isFullTank } : {}),
    ...(raw.tankStatus !== undefined ? { tankStatus: raw.tankStatus } : {}),
    ...(raw.missedPrevious !== undefined ? { missedPrevious: raw.missedPrevious } : {}),
    ...(raw.comment !== undefined ? { comment: raw.comment } : {}),
    ...(raw.source !== undefined ? { source: raw.source as CreateExpenseRequest["source"] } : {}),
    ...(raw.ofdFiscalKey !== undefined ? { ofdFiscalKey: raw.ofdFiscalKey } : {}),
    ...(raw.templateId !== undefined ? { templateId: raw.templateId as number | null } : {}),
    ...(raw.inboundDraftId !== undefined ? { inboundDraftId: raw.inboundDraftId } : {}),
    ...(raw.tripId !== undefined ? { tripId: raw.tripId } : {}),
    ...(raw.expectedServicePayments !== undefined ? { expectedServicePayments: raw.expectedServicePayments } : {}),
  };
}

function parseOdometerBody(raw: unknown): CreateOdometerRequest | null {
  if (!isStrictRecord(raw, ODOMETER_BODY_KEYS)) return null;
  if (!isSafeInt(raw.odometerKm) || raw.odometerKm < 1 || raw.odometerKm > 9_999_999) return null;
  if (raw.recordedDate !== undefined && !isIsoDate(raw.recordedDate)) return null;
  return {
    odometerKm: raw.odometerKm,
    ...(raw.recordedDate !== undefined ? { recordedDate: raw.recordedDate } : {}),
  };
}

function parsePayload(raw: unknown): OfflineQueuePayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const kind = (raw as RecordObj).kind;
  if (kind === "fuel" || kind === "expense") {
    if (!isStrictRecord(raw, BODY_PAYLOAD_KEYS)) return null;
    const body = parseExpenseBody(raw.body);
    if (!body) return null;
    if (kind === "fuel" ? body.category !== "fuel" : body.category === "fuel") return null;
    return { kind, body };
  }
  if (kind === "odometer") {
    if (!isStrictRecord(raw, BODY_PAYLOAD_KEYS)) return null;
    const body = parseOdometerBody(raw.body);
    if (!body) return null;
    return { kind, body };
  }
  if (kind === "symptom") {
    if (!isStrictRecord(raw, SYMPTOM_PAYLOAD_KEYS)) return null;
    if (typeof raw.note !== "string") return null;
    const note = raw.note.trim();
    if (note.length < 1 || note.length > 500 || !isIsoDate(raw.date)) return null;
    if (raw.odometerKm !== null && (!isSafeInt(raw.odometerKm) || raw.odometerKm < 1 || raw.odometerKm > 9_999_999)) return null;
    if (!Array.isArray(raw.zones) || raw.zones.length > 8) return null;
    const seen = new Set<string>();
    const zones: ServiceZone[] = [];
    for (const z of raw.zones) {
      if (typeof z !== "string" || !SERVICE_ZONES.has(z) || seen.has(z)) return null;
      seen.add(z);
      zones.push(z as ServiceZone);
    }
    return { kind, note, date: raw.date, odometerKm: raw.odometerKm, zones };
  }
  if (kind === "savedPlaces") {
    if (!isStrictRecord(raw, SAVED_PLACES_PAYLOAD_KEYS)) return null;
    if (!isPosInt(raw.revision)) return null;
    const places = parseSavedPlaces(raw.places);
    if (!places) return null;
    const parsedBase = raw.basePlaces === undefined ? undefined : parseSavedPlaces(raw.basePlaces);
    if (parsedBase === null) return null;
    return { kind, places, ...(parsedBase !== undefined ? { basePlaces: parsedBase } : {}), revision: raw.revision };
  }
  return null;
}

function parseState(raw: unknown): OfflineQueueState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const status = (raw as RecordObj).status;
  if (status === "pending") {
    if (!isStrictRecord(raw, PENDING_STATE_KEYS)) return null;
    if (!isNonNegInt(raw.attempts) || !isNonNegInt(raw.nextAttemptAt)) return null;
    if (raw.lastError !== undefined && (typeof raw.lastError !== "string" || raw.lastError.length > 500)) return null;
    return {
      status,
      attempts: raw.attempts,
      nextAttemptAt: raw.nextAttemptAt,
      ...(raw.lastError !== undefined ? { lastError: raw.lastError } : {}),
    };
  }
  if (status === "failed") {
    if (!isStrictRecord(raw, FAILED_STATE_KEYS)) return null;
    if (typeof raw.code !== "string" || raw.code.length < 1 || raw.code.length > 120) return null;
    if (typeof raw.message !== "string" || raw.message.length < 1 || raw.message.length > 500) return null;
    if (raw.httpStatus !== undefined && (!isSafeInt(raw.httpStatus) || raw.httpStatus < 100 || raw.httpStatus > 599)) return null;
    if (!isNonNegInt(raw.failedAt)) return null;
    return {
      status,
      code: raw.code,
      message: raw.message,
      ...(raw.httpStatus !== undefined ? { httpStatus: raw.httpStatus } : {}),
      failedAt: raw.failedAt,
    };
  }
  if (status === "synced") {
    if (!isStrictRecord(raw, SYNCED_STATE_KEYS)) return null;
    if (!isNonNegInt(raw.syncedAt)) return null;
    if (raw.resultId !== undefined && !isPosInt(raw.resultId)) return null;
    return {
      status,
      syncedAt: raw.syncedAt,
      ...(raw.resultId !== undefined ? { resultId: raw.resultId } : {}),
    };
  }
  return null;
}

function validateOperation(raw: unknown): OfflineOperation | null {
  if (!isStrictRecord(raw, OPERATION_KEYS)) return null;
  if (!isPosInt(raw.seq) || typeof raw.id !== "string" || !UUID_V4.test(raw.id)) return null;
  if (!isPosInt(raw.userId) || !isPosInt(raw.carId) || typeof raw.carName !== "string") return null;
  const carName = raw.carName.trim();
  if (carName.length < 1 || carName.length > 80 || !isNonNegInt(raw.createdAt) || !isIsoDate(raw.date)) return null;
  const payload = parsePayload(raw.payload);
  const state = parseState(raw.state);
  if (!payload || !state) return null;
  if (payloadDate(payload, raw.date) !== raw.date) return null;
  return {
    seq: raw.seq,
    id: raw.id,
    userId: raw.userId,
    carId: raw.carId,
    carName,
    createdAt: raw.createdAt,
    date: raw.date,
    payload,
    state,
  };
}

export function parseOfflineOperation(value: unknown): OfflineOperation {
  const parsed = validateOperation(value);
  if (!parsed) throw new Error("Invalid offline queue operation");
  return parsed;
}

export function safeParseOfflineOperation(
  value: unknown,
): { success: true; data: OfflineOperation } | { success: false; error: Error } {
  const parsed = validateOperation(value);
  return parsed
    ? { success: true, data: parsed }
    : { success: false, error: new Error("Invalid offline queue operation") };
}

export function kindForCategory(category: ExpenseCategory): OfflineExpenseKind {
  return category === "fuel" ? "fuel" : "expense";
}

export function payloadDate(payload: OfflineQueuePayload, fallback: string): string {
  switch (payload.kind) {
    case "fuel":
    case "expense":
      return payload.body.date ?? fallback;
    case "odometer":
      return payload.body.recordedDate ?? fallback;
    case "symptom":
      return payload.date;
    case "savedPlaces":
      return fallback;
  }
}

export function operationKindLabel(operation: Pick<OfflineOperation, "payload">): string {
  switch (operation.payload.kind) {
    case "fuel":
      return t("offline-queue-model.fillUp");
    case "expense":
      return t("offline-queue-model.expense");
    case "odometer":
      return t("offline-queue-model.mileage");
    case "symptom":
      return t("offline-queue-model.symptom");
    case "savedPlaces":
      return t("offline-queue-model.savedPlaces");
  }
}

export function operationAmountKopecks(operation: Pick<OfflineOperation, "payload">): number | null {
  const { payload } = operation;
  if (payload.kind === "fuel" || payload.kind === "expense") return payload.body.amountKopecks;
  return null;
}

// Capped exponential backoff with full jitter.
export const RETRY_BASE_MS = 1_000;
export const RETRY_CAP_MS = 60_000;

export function retryDelay(attempts: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, Math.min(20, attempts - 1));
  const ceiling = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** exponent);
  const sample = Math.min(0.999999, Math.max(0, random()));
  return Math.floor(ceiling * sample);
}

export function pendingState(
  now: number,
  options: { attempts?: number; nextAttemptAt?: number; lastError?: string } = {},
): Extract<OfflineQueueState, { status: "pending" }> {
  return {
    status: "pending",
    attempts: Math.max(0, Math.floor(options.attempts ?? 0)),
    nextAttemptAt: Math.max(0, Math.floor(options.nextAttemptAt ?? now)),
    ...(options.lastError ? { lastError: options.lastError.slice(0, 500) } : {}),
  };
}

export function markOperationSynced(
  operation: OfflineOperation,
  now: number,
  resultId?: number,
): OfflineOperation {
  return {
    ...operation,
    state: {
      status: "synced",
      syncedAt: Math.max(0, Math.floor(now)),
      ...(resultId !== undefined && Number.isSafeInteger(resultId) && resultId > 0 ? { resultId } : {}),
    },
  };
}

export function markOperationRetry(
  operation: OfflineOperation,
  now: number,
  random: () => number,
  message: string,
): OfflineOperation {
  const attempts = (operation.state.status === "pending" ? operation.state.attempts : 0) + 1;
  return {
    ...operation,
    state: pendingState(now + retryDelay(attempts, random), {
      attempts,
      lastError: message,
    }),
  };
}

export function markOperationFailed(
  operation: OfflineOperation,
  now: number,
  failure: { code: string; message: string; httpStatus?: number },
): OfflineOperation {
  return {
    ...operation,
    state: {
      status: "failed",
      code: failure.code.slice(0, 120),
      message: failure.message.slice(0, 500),
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
      failedAt: Math.max(0, Math.floor(now)),
    },
  };
}

export function resetOperationForRetry(operation: OfflineOperation, now: number): OfflineOperation {
  if (operation.state.status !== "failed") return operation;
  return { ...operation, state: pendingState(now) };
}

export interface OfflineQueueCounts {
  pending: number;
  failed: number;
  synced: number;
}

export function queueCounts(operations: readonly OfflineOperation[]): OfflineQueueCounts {
  const counts: OfflineQueueCounts = { pending: 0, failed: 0, synced: 0 };
  for (const operation of operations) counts[operation.state.status]++;
  return counts;
}

// Each car drains in strict seq order, so a later row's earlier timestamp
// must not wake the loop while the head of that car is still backing off.
export function nextPendingDueAt(operations: readonly OfflineOperation[]): number | null {
  const headCars = new Set<number>();
  let earliest = Infinity;
  for (const operation of [...operations].sort((a, b) => a.seq - b.seq)) {
    if (operation.state.status !== "pending" || headCars.has(operation.carId)) continue;
    headCars.add(operation.carId);
    earliest = Math.min(earliest, operation.state.nextAttemptAt);
  }
  return Number.isFinite(earliest) ? earliest : null;
}
