import {
  ApiError,
  createCarApi,
  getErrorMessage,
  isRetryableWriteError,
  NetworkError,
} from "./api.ts";
import { OfflineStorageUnavailableError } from "./offline-storage-error.ts";
import { t } from "./i18n.ts";
import {
  clearSavedPlacesPending, loadSavedPlaceConflicts, loadSavedPlacesPending, saveSavedPlaceConflicts, saveSavedPlaces,
} from "./saved-places.ts";
import {
  markOperationFailed,
  markOperationRetry,
  markOperationSynced,
  parseOfflineOperation,
  pendingState,
  resetOperationForRetry,
  safeParseOfflineOperation,
  type NewOfflineOperation,
  type OfflineOperation,
  type OfflineQueuePayload,
} from "./offline-queue-model.ts";

export const OFFLINE_QUEUE_DB_NAME = "checkin-offline-queue";
const DB_VERSION = 1;
const STORE = "operations";
export const SYNCED_RETENTION_MS = 24 * 60 * 60_000;
export const SYNCED_MAX_RECORDS = 30;
export const OTHER_ACCOUNT_RETENTION_MS = 30 * 24 * 60 * 60_000;

export interface OfflineQueueStorage {
  list(): Promise<OfflineOperation[]>;
  add(operation: NewOfflineOperation): Promise<OfflineOperation>;
  replaceRejected(original: OfflineOperation, replacement: OfflineOperation): Promise<boolean>;
  update(operation: OfflineOperation): Promise<boolean>;
  remove(operation: OfflineOperation, unsentOnly?: boolean): Promise<boolean>;
  clearUser(userId: number): Promise<void>;
  clearAll(): Promise<void>;
}

// Sequence numbers can be reused after another tab clears the database.
function sameOperation(current: OfflineOperation | undefined, expected: OfflineOperation): current is OfflineOperation {
  return current?.seq === expected.seq && current.id === expected.id &&
    current.userId === expected.userId && current.carId === expected.carId;
}

export function rejectedExpense(operation: OfflineOperation) {
  const { state, payload } = operation;
  return state.status === "failed" &&
    (state.httpStatus === 400 || state.httpStatus === 422 || (!state.httpStatus && state.code === "validation_error")) &&
    (payload.kind === "fuel" || payload.kind === "expense") ? payload.body : undefined;
}

function canReplace(current: OfflineOperation | undefined, original: OfflineOperation, next: OfflineOperation): boolean {
  if (!sameOperation(current, original) || current.state.status !== "failed" || original.state.status !== "failed" ||
    current.state.failedAt !== original.state.failedAt || current.state.code !== original.state.code ||
    next.seq !== current.seq || next.id === current.id || next.userId !== current.userId || next.carId !== current.carId ||
    next.state.status !== "pending" || (next.payload.kind !== "fuel" && next.payload.kind !== "expense")) return false;
  const body = rejectedExpense(current);
  return !!body && (body.ledgerCurrency ?? "RUB") === (next.payload.body.ledgerCurrency ?? "RUB");
}

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export class MemoryOfflineQueueStorage implements OfflineQueueStorage {
  private records = new Map<number, OfflineOperation>();
  private nextSeq = 1;

  async list(): Promise<OfflineOperation[]> {
    return Array.from(this.records.values())
      .sort((a, b) => a.seq - b.seq)
      .map(clone);
  }

  async add(operation: NewOfflineOperation): Promise<OfflineOperation> {
    const seq = this.nextSeq;
    const parsed = parseOfflineOperation({ ...operation, seq });
    if (Array.from(this.records.values()).some((record) => record.id === parsed.id)) {
      throw new Error("duplicate offline operation id");
    }
    this.nextSeq++;
    this.records.set(seq, clone(parsed));
    return clone(parsed);
  }

  async update(operation: OfflineOperation): Promise<boolean> {
    const parsed = parseOfflineOperation(operation);
    const current = this.records.get(parsed.seq);
    if (!sameOperation(current, parsed) || current.state.status === "synced") return false;
    this.records.set(parsed.seq, { ...current, state: parsed.state });
    return true;
  }

  async replaceRejected(original: OfflineOperation, replacement: OfflineOperation): Promise<boolean> {
    const next = parseOfflineOperation(replacement);
    if (!canReplace(this.records.get(original.seq), original, next) ||
      [...this.records.values()].some(record => record.id === next.id)) return false;
    this.records.set(original.seq, clone(next));
    return true;
  }

  async remove(operation: OfflineOperation, unsentOnly = false): Promise<boolean> {
    const current = this.records.get(operation.seq);
    return sameOperation(current, operation) && (!unsentOnly || current.state.status !== "synced") &&
      this.records.delete(operation.seq);
  }

  async clearUser(userId: number): Promise<void> {
    for (const [seq, record] of this.records) {
      if (record.userId === userId) this.records.delete(seq);
    }
  }

  async clearAll(): Promise<void> {
    this.records.clear();
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** Another tab may still run a version that deletes the whole database. */
function closeOnVersionChange(db: IDBDatabase): IDBDatabase {
  db.onversionchange = () => db.close();
  return db;
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is unavailable"));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_QUEUE_DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "seq", autoIncrement: true });
        store.createIndex("id", "id", { unique: true });
        store.createIndex("userId", "userId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(closeOnVersionChange(request.result));
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

export class IndexedDbOfflineQueueStorage implements OfflineQueueStorage {
  private db: Promise<IDBDatabase> | null = null;
  private readonly databaseName: string;

  constructor(databaseName = OFFLINE_QUEUE_DB_NAME) {
    this.databaseName = databaseName;
  }

  private open(): Promise<IDBDatabase> {
    if (this.databaseName === OFFLINE_QUEUE_DB_NAME) {
      if (!this.db) {
        this.db = openDatabase().catch((error) => {
          this.db = null;
          throw error;
        });
      }
      return this.db;
    }
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.databaseName, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: "seq", autoIncrement: true });
          store.createIndex("id", "id", { unique: true });
          store.createIndex("userId", "userId", { unique: false });
        }
      };
      request.onsuccess = () => resolve(closeOnVersionChange(request.result));
      request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    });
  }

  private async openDurably(): Promise<IDBDatabase> {
    try {
      return await this.open();
    } catch (error) {
      if (error instanceof OfflineStorageUnavailableError) throw error;
      throw new OfflineStorageUnavailableError();
    }
  }

  async list(): Promise<OfflineOperation[]> {
    const db = await this.open();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const records = await requestResult(store.getAll());
    const valid: OfflineOperation[] = [];
    for (const raw of records) {
      const parsed = safeParseOfflineOperation(raw);
      if (parsed.success) {
        valid.push(parsed.data);
      } else if (raw && typeof raw === "object" && typeof (raw as { seq?: unknown }).seq === "number") {
        // Corrupt records never enter the queue surface.
        store.delete((raw as { seq: number }).seq);
      }
    }
    await transactionDone(tx);
    return valid.sort((a, b) => a.seq - b.seq);
  }

  async add(operation: NewOfflineOperation): Promise<OfflineOperation> {
    // Validate before touching the database so corrupt input is never stored.
    parseOfflineOperation({ ...operation, seq: 1 });
    const db = await this.openDurably();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const key = await requestResult(store.add(clone(operation)));
    await transactionDone(tx);
    return parseOfflineOperation({ ...operation, seq: Number(key) });
  }

  update(operation: OfflineOperation): Promise<boolean> {
    return this.mutate(parseOfflineOperation(operation), "update");
  }

  async replaceRejected(original: OfflineOperation, replacement: OfflineOperation): Promise<boolean> {
    const next = parseOfflineOperation(replacement);
    const db = await this.openDurably();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    // A concurrent retry, deletion or correction must win over a stale editor.
    const current = safeParseOfflineOperation(await requestResult(store.get(original.seq)));
    if (!current.success || !canReplace(current.data, original, next)) return false;
    store.put(next);
    await transactionDone(tx);
    return true;
  }

  remove(operation: OfflineOperation, unsentOnly = false): Promise<boolean> {
    return this.mutate(operation, "remove", unsentOnly);
  }

  private async mutate(operation: OfflineOperation, action: "update" | "remove", unsentOnly = false): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    // Read and write in one transaction so another tab cannot delete between them.
    const current = await requestResult(store.get(operation.seq));
    if (!sameOperation(current, operation)) return false;
    if (action === "remove") {
      if (unsentOnly && current.state.status === "synced") return false;
      store.delete(operation.seq);
    } else {
      if (current.state.status === "synced") return false;
      store.put({ ...current, state: operation.state });
    }
    await transactionDone(tx);
    return true;
  }

  async clearUser(userId: number): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const records = await requestResult(store.getAll());
    for (const raw of records) {
      if (raw && typeof raw === "object" && (raw as { userId?: unknown }).userId === userId &&
          typeof (raw as { seq?: unknown }).seq === "number") {
        store.delete((raw as { seq: number }).seq);
      }
    }
    await transactionDone(tx);
  }

  async clearAll(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    await transactionDone(tx);
  }
}

class UnavailableOfflineQueueStorage implements OfflineQueueStorage {
  async list(): Promise<OfflineOperation[]> {
    return [];
  }

  async add(): Promise<OfflineOperation> {
    throw new OfflineStorageUnavailableError();
  }

  async update(): Promise<boolean> {
    throw new OfflineStorageUnavailableError();
  }

  async replaceRejected(): Promise<boolean> {
    throw new OfflineStorageUnavailableError();
  }

  async remove(): Promise<boolean> {
    throw new OfflineStorageUnavailableError();
  }

  async clearUser(): Promise<void> {
    throw new OfflineStorageUnavailableError();
  }

  async clearAll(): Promise<void> {
    throw new OfflineStorageUnavailableError();
  }
}

export function createOfflineQueueStorage(): OfflineQueueStorage {
  if (typeof indexedDB !== "undefined") return new IndexedDbOfflineQueueStorage();
  return new UnavailableOfflineQueueStorage();
}

/** Drops what this account queued on the device. Callers run it only on an explicit sign-out. */
export async function clearOfflineQueueForUser(userId: number, storage = createOfflineQueueStorage()): Promise<void> {
  try {
    await storage.clearUser(userId);
  } catch {
    // Account scoping in the engine still prevents sending another user's queue.
  }
}

/**
 * Another account's unsent records wait for its next sign-in on this device.
 * The engine never shows or sends them for the current account.
 */
export async function pruneOtherAccountsQueue(
  userId: number, storage = createOfflineQueueStorage(), now = Date.now(),
): Promise<void> {
  try {
    const operations = await storage.list();
    await Promise.all(operations
      .filter(({ userId: owner, state, createdAt }) => owner !== userId &&
        (state.status === "synced" || now - createdAt > OTHER_ACCOUNT_RETENTION_MS))
      .map((operation) => storage.remove(operation)));
  } catch {
    // Cleanup runs again on the next sign-in.
  }
}

export type QueueFailure =
  | { retryable: true; message: string }
  | { retryable: false; code: string; message: string; httpStatus?: number };

export function queueFailureMessage(state: Extract<OfflineOperation["state"], { status: "failed" }>): string {
  if (state.httpStatus === 401 || state.code === "unauthorized") return t("R5Capture.sessionExpired");
  const status = state.httpStatus ?? (state.code === "validation_error" ? 400 : 0);
  return getErrorMessage(new ApiError(status, state.code, state.message));
}

export function classifyQueueError(error: unknown): QueueFailure {
  if (error instanceof NetworkError) {
    return { retryable: true, message: error.message || t("R5Capture.unreachable") };
  }
  if (error instanceof ApiError) {
    if (isRetryableWriteError(error)) {
      return { retryable: true, message: error.message || getErrorMessage(error) };
    }
    if (error.status === 401) {
      return {
        retryable: false,
        code: error.code || "unauthorized",
        message: t("R5Capture.sessionExpired"),
        httpStatus: 401,
      };
    }
    return {
      retryable: false,
      code: error.code || `http_${error.status}`,
      message: error.message || getErrorMessage(error),
      httpStatus: error.status,
    };
  }
  return {
    retryable: false,
    code: "unknown_error",
    message: error instanceof Error && error.message
      ? error.message
      : t("OfflineQueueSheet.notSent"),
  };
}

export interface QueueSendResult {
  resultId?: number;
}

export async function sendOfflineOperation(operation: OfflineOperation): Promise<QueueSendResult> {
  const carApi = createCarApi(operation.carId);
  const { payload } = operation;
  switch (payload.kind) {
    case "fuel":
    case "expense": {
      const saved = await carApi.createExpense(payload.body, operation.id);
      return { resultId: saved.id };
    }
    case "odometer": {
      const saved = await carApi.createOdometer(payload.body, operation.id);
      return { resultId: saved.reading.id };
    }
    case "symptom": {
      const saved = await carApi.createSymptom({
        note: payload.note,
        date: payload.date,
        zones: payload.zones,
        ...(payload.odometerKm !== null ? { odometerKm: payload.odometerKm } : {}),
      }, operation.id);
      return { resultId: saved.id };
    }
    case "savedPlaces": {
      const response = await carApi.putSavedPlaces(payload.places, payload.basePlaces);
      if (response.conflicts?.length) {
        const existing = loadSavedPlaceConflicts(operation.userId, operation.carId);
        const byID = new Map(existing.map(conflict => [conflict.id, conflict]));
        for (const conflict of response.conflicts) byID.set(conflict.id, conflict);
        saveSavedPlaceConflicts(operation.userId, operation.carId, [...byID.values()]);
      }
      const pendingRevision = loadSavedPlacesPending(operation.userId, operation.carId);
      if (pendingRevision === null || pendingRevision <= payload.revision) {
        saveSavedPlaces(operation.userId, operation.carId, response.places);
        clearSavedPlacesPending(operation.userId, operation.carId, payload.revision);
      }
      return {};
    }
  }
}

export interface EnqueueOperationInput {
  replacementFor?: OfflineOperation;
  id: string;
  carId: number;
  carName: string;
  date: string;
  payload: OfflineQueuePayload;
  attempts?: number;
  nextAttemptAt?: number;
  lastError?: string;
}

export interface OfflineQueueEngineOptions {
  storage: OfflineQueueStorage;
  userId: number;
  send?: (operation: OfflineOperation) => Promise<QueueSendResult | void>;
  /** Requests carry the browser's current session, so a departed account must stop sending. */
  canSend?: () => boolean;
  now?: () => number;
  random?: () => number;
  onSynced?: (operation: OfflineOperation) => void | Promise<void>;
  onChange?: (operations: OfflineOperation[]) => void;
  onActiveChange?: (active: ReadonlySet<number>) => void;
}

export class OfflineQueueEngine {
  private readonly options: OfflineQueueEngineOptions;
  private readonly storage: OfflineQueueStorage;
  private readonly userId: number;
  private readonly send: (operation: OfflineOperation) => Promise<QueueSendResult | void>;
  private readonly now: () => number;
  private readonly random: () => number;
  private drainPromise: Promise<void> | null = null;
  private readonly active = new Set<number>();

  constructor(options: OfflineQueueEngineOptions) {
    this.options = options;
    this.storage = options.storage;
    this.userId = options.userId;
    this.send = options.send ?? sendOfflineOperation;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  list(): Promise<OfflineOperation[]> {
    return this.storage.list().then((records) => this.scope(records));
  }

  private scope(records: OfflineOperation[]): OfflineOperation[] {
    return records
      .filter((record) => record.userId === this.userId)
      .sort((a, b) => a.seq - b.seq);
  }

  private async emit(): Promise<void> {
    const operations = await this.list();
    this.options.onChange?.(operations);
  }

  private setActive(seq: number, active: boolean): void {
    if (active) this.active.add(seq);
    else this.active.delete(seq);
    this.options.onActiveChange?.(new Set(this.active));
  }

  async enqueue(input: EnqueueOperationInput, onPersisted?: () => void): Promise<OfflineOperation> {
    const now = this.now();
    const operation: NewOfflineOperation = {
      id: input.id,
      userId: this.userId,
      carId: input.carId,
      carName: input.carName,
      createdAt: now,
      date: input.date,
      payload: input.payload,
      state: pendingState(now, {
        attempts: input.attempts,
        nextAttemptAt: input.nextAttemptAt,
        lastError: input.lastError,
      }),
    };
    let added: OfflineOperation;
    if (input.replacementFor) {
      added = parseOfflineOperation({ ...operation, seq: input.replacementFor.seq });
      if (!await this.storage.replaceRejected(input.replacementFor, added)) {
        throw new ApiError(409, "queue_changed", t("R5Capture.queueChanged"));
      }
    } else {
      added = await this.storage.add(operation);
    }
    try {
      onPersisted?.();
      await this.emit();
    } catch {
      // The write already committed. Reporting failure here invites a second entry.
    }
    return added;
  }

  async retry(seq: number, id?: string): Promise<OfflineOperation | null> {
    const operation = (await this.list()).find((item) => item.seq === seq);
    if (!operation || (id !== undefined && operation.id !== id) || operation.state.status !== "failed") return null;
    const updated = resetOperationForRetry(operation, this.now());
    const changed = await this.storage.update(updated);
    await this.emit();
    return changed ? updated : null;
  }

  /** Re-arm failures caused by an expired session once, on a fresh sign-in mount. */
  async requeueUnauthorized(): Promise<number> {
    const now = this.now();
    const unauthorized = (await this.list()).filter(
      (operation) => operation.state.status === "failed" &&
        (operation.state.httpStatus === 401 || operation.state.code === "unauthorized"),
    );
    let changed = 0;
    for (const operation of unauthorized) {
      if (await this.storage.update(resetOperationForRetry(operation, now))) changed++;
    }
    if (unauthorized.length > 0) await this.emit();
    return changed;
  }

  async remove(seq: number, id?: string): Promise<boolean> {
    if (this.active.has(seq)) return false;
    const operation = (await this.list()).find((item) => item.seq === seq);
    if (!operation || this.active.has(seq)) return false;
    if (id !== undefined && (operation.id !== id || operation.state.status === "synced")) return false;
    const removed = await this.storage.remove(operation, id !== undefined);
    await this.emit();
    return removed;
  }

  async pruneSynced(): Promise<number> {
    const now = this.now();
    const synced = (await this.list())
      .filter((operation) => operation.state.status === "synced")
      .sort((a, b) => {
        const left = a.state.status === "synced" ? a.state.syncedAt : 0;
        const right = b.state.status === "synced" ? b.state.syncedAt : 0;
        return right - left || b.seq - a.seq;
      });
    const expired = synced.filter((operation, index) => {
      if (index >= SYNCED_MAX_RECORDS) return true;
      return operation.state.status === "synced" && now - operation.state.syncedAt > SYNCED_RETENTION_MS;
    });
    let removed = 0;
    for (const operation of expired) if (await this.storage.remove(operation)) removed++;
    if (expired.length > 0) await this.emit();
    return removed;
  }

  drain(options: { force?: boolean } = {}): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    const run = async () => {
      const pending = (await this.list()).filter(
        (operation): operation is OfflineOperation => operation.state.status === "pending",
      );
      const byCar = new Map<number, OfflineOperation[]>();
      for (const operation of pending) {
        const group = byCar.get(operation.carId) ?? [];
        group.push(operation);
        byCar.set(operation.carId, group);
      }
      try {
        await Promise.all(Array.from(byCar.values()).map(async (operations) => {
          for (const snapshot of operations) {
            const operation = (await this.list()).find((item) => sameOperation(item, snapshot));
            if (!operation || operation.state.status !== "pending" || this.active.has(operation.seq)) continue;
            if (!options.force && operation.state.nextAttemptAt > this.now()) break;
            if (this.options.canSend?.() === false) break;
            this.setActive(operation.seq, true);
            try {
              let result: QueueSendResult | void;
              try {
                result = await this.send(operation);
              } catch (error) {
                const finishedAt = this.now();
                const current = (await this.list()).find((item) => sameOperation(item, operation));
                if (!current || current.state.status !== "pending") continue;
                const failure = classifyQueueError(error);
                if (failure.retryable) {
                  await this.storage.update(
                    markOperationRetry(current, finishedAt, this.random, failure.message),
                  );
                  break;
                }
                await this.storage.update(markOperationFailed(current, finishedAt, failure));
                continue;
              }
              const current = (await this.list()).find((item) => sameOperation(item, operation));
              if (!current) continue;
              const synced = markOperationSynced(current, this.now(), result?.resultId);
              if (!await this.storage.update(synced)) continue;
              try {
                await this.options.onSynced?.(synced);
              } catch {
                // A UI refresh failure must not turn a committed write into a retry.
              }
            } finally {
              this.setActive(operation.seq, false);
            }
          }
        }));
      } finally {
        await this.emit();
      }
    };
    this.drainPromise = run().finally(() => {
      this.drainPromise = null;
    });
    return this.drainPromise;
  }
}
