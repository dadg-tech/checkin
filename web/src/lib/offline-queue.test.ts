import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import type { CreateExpenseRequest, ExpenseCategory } from "@shared/types";
import { ApiError, getErrorMessage, NetworkError, isRetryableWriteError } from "./api.ts";
import { generateIdempotencyKey } from "./draft.ts";
import {
  classifyQueueError,
  clearOfflineQueueForUser,
  createOfflineQueueStorage,
  OfflineQueueEngine,
  OTHER_ACCOUNT_RETENTION_MS,
  pruneOtherAccountsQueue,
  rejectedExpense,
  sendOfflineOperation,
  SYNCED_MAX_RECORDS,
  SYNCED_RETENTION_MS,
  type OfflineQueueStorage,
  type QueueSendResult,
} from "./offline-queue.ts";
import {
  OFFLINE_STORAGE_UNAVAILABLE_MESSAGE,
  OfflineStorageUnavailableError,
} from "./offline-storage-error.ts";
import {
  markOperationFailed,
  markOperationRetry,
  markOperationSynced,
  nextPendingDueAt,
  parseOfflineOperation,
  pendingState,
  queueCounts,
  resetOperationForRetry,
  RETRY_BASE_MS,
  RETRY_CAP_MS,
  retryDelay,
  safeParseOfflineOperation,
  type NewOfflineOperation,
  type OfflineOperation,
  type OfflineQueuePayload,
} from "./offline-queue-model.ts";

function sameOperation(current: OfflineOperation | undefined, expected: OfflineOperation): current is OfflineOperation {
  return current?.seq === expected.seq && current.id === expected.id &&
    current.userId === expected.userId && current.carId === expected.carId;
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

class MemoryOfflineQueueStorage implements OfflineQueueStorage {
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

const fuelBody: CreateExpenseRequest = {
  category: "fuel",
  amountKopecks: 3_200_00,
  date: "2026-12-12",
  liters: 48.5,
  odometerKm: 84_200,
  isFullTank: true,
  missedPrevious: false,
  comment: "АЗС",
  source: "manual",
};

function expensePayload(category: "fuel" | "wash" = "fuel"): OfflineQueuePayload {
  return category === "fuel"
    ? { kind: "fuel", body: fuelBody }
    : { kind: "expense", body: { ...fuelBody, category: "wash", liters: null, isFullTank: undefined, missedPrevious: undefined } };
}

function baseOperation(overrides: Partial<OfflineOperation> = {}): OfflineOperation {
  return {
    seq: 1,
    id: generateIdempotencyKey(),
    userId: 7,
    carId: 12,
    carName: "Тигуан",
    createdAt: 1_000,
    date: "2026-12-12",
    payload: expensePayload(),
    state: pendingState(1_000),
    ...overrides,
  };
}

function engineFor(
  storage: OfflineQueueStorage,
  userId: number,
  send: (op: OfflineOperation) => Promise<QueueSendResult | void>,
  now: () => number,
  random: () => number = () => 0.5,
  onSynced?: (op: OfflineOperation) => void | Promise<void>,
) {
  return new OfflineQueueEngine({ storage, userId, send, now, random, onSynced });
}

async function enqueuePayload(
  engine: OfflineQueueEngine,
  payload: OfflineQueuePayload,
  id = generateIdempotencyKey(),
  options: { date?: string; carId?: number; carName?: string } = {},
) {
  return engine.enqueue({
    id,
    carId: options.carId ?? 12,
    carName: options.carName ?? "Тигуан",
    date: options.date ?? "2026-12-12",
    payload,
  });
}

test("stored queue errors and both device confirmations follow the current English language", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    Object.defineProperty(globalThis, "localStorage", { value: { getItem: key => key === "checkin.language" ? "en" : null } });
    const { classifyQueueError, queueFailureMessage } = await import("${new URL("./offline-queue.ts", import.meta.url).href}");
    const { ApiError } = await import("${new URL("./api.ts", import.meta.url).href}");
    const { t } = await import("${new URL("./i18n.ts", import.meta.url).href}");
    console.log(queueFailureMessage({ status: "failed", code: "unauthorized", message: "Войдите снова", failedAt: 1 }));
    console.log(queueFailureMessage({ status: "failed", code: "validation_error", message: "Проверьте сумму", httpStatus: 400, failedAt: 1 }));
    console.log(classifyQueueError(new ApiError(503, "internal_error", "Server detail")).message);
    console.log(t("R5Capture.savedRetry"), t("R5Capture.savedOffline"));
  `], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Sign in again/);
  assert.match(result.stdout, /retry automatically/);
  assert.doesNotMatch(result.stdout, /Server detail|offline|connection/i);
  assert.doesNotMatch(result.stdout, /[А-Яа-я]|undefined/);
  assert.equal(result.stdout.match(/Saved on this device/g)?.length, 2);
});

test("repair replaces only the original rejected expense, with a fresh key and the same queue slot", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => { throw new ApiError(400, "validation_error", "Проверьте"); }, () => 1000);
  await enqueuePayload(engine, expensePayload());
  await engine.drain();
  const [original] = await engine.list();
  assert.ok(original && original.state.status === "failed");
  const repair = {
    id: generateIdempotencyKey(), carId: original.carId, carName: original.carName,
    date: original.date, payload: expensePayload("wash"), replacementFor: original,
  };
  await assert.rejects(engine.enqueue({ ...repair, id: original.id }));
  await assert.rejects(engine.enqueue({ ...repair, carId: 99 }));
  await assert.rejects(engine.enqueue({ ...repair, payload: { kind: "fuel", body: { ...fuelBody, amountKopecks: -1 } } }));
  await assert.rejects(engineFor(storage, 8, async () => {}, () => 1000).enqueue(repair));
  assert.deepEqual(await engine.list(), [original]);
  const replacement = await engine.enqueue(repair);
  assert.equal(replacement.state.status, "pending");
  assert.equal(replacement.seq, original.seq);
  assert.equal(replacement.payload.kind, "expense");
  assert.equal(replacement.id, repair.id);
  await assert.rejects(engine.enqueue({ ...repair, id: generateIdempotencyKey() }));
  assert.deepEqual(await engine.list(), [replacement]);
  await engine.drain();
  assert.equal(await engine.retry(original.seq, original.id), null);
  assert.equal((await engine.list())[0]?.state.status, "failed");
});

test("repair cannot overwrite a retry started by another tab", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => { throw new ApiError(422, "validation_error", "Проверьте"); }, () => 1000);
  await enqueuePayload(engine, expensePayload());
  await engine.drain();
  const [original] = await engine.list();
  assert.ok(original && original.state.status === "failed");
  const retry = await engine.retry(original.seq);
  await assert.rejects(engine.enqueue({
    ...original, payload: expensePayload("wash"), id: generateIdempotencyKey(), replacementFor: original,
  }));
  assert.deepEqual(await engine.list(), [retry]);
});

test("queued expenses retain explicit trip membership and exclusion", () => {
  for (const tripId of [24, 0]) {
    const restored = parseOfflineOperation(JSON.parse(JSON.stringify(baseOperation({
      payload: { kind: "fuel", body: { ...fuelBody, tripId } },
    }))));
    assert.equal(restored.payload.kind, "fuel");
    assert.equal(restored.payload.body.tripId, tripId);
  }
  assert.equal(safeParseOfflineOperation(baseOperation({
    payload: { kind: "fuel", body: { ...fuelBody, tripId: -1 } },
  })).success, false);
});

test("queued inbound edits keep the draft ID and unknown tank status", () => {
  const operation = baseOperation({
    payload: { kind: "fuel", body: { ...fuelBody, inboundDraftId: 54, isFullTank: false, tankStatus: "unknown" } },
  });
  const restored = parseOfflineOperation(JSON.parse(JSON.stringify(operation)));
  assert.deepEqual(restored.payload, operation.payload);
});

test("queued expense comments use the same character limit as online saves", () => {
  const comment = "а".repeat(498) + "🚗🧾";
  const payload = { kind: "fuel" as const, body: { ...fuelBody, comment } };
  assert.deepEqual(parseOfflineOperation(baseOperation({ payload })).payload, payload);
  const longer = baseOperation({ payload: { ...payload, body: { ...payload.body, comment: comment + "а" } } });
  assert.equal(safeParseOfflineOperation(longer).success, false);
});

test("queued expenses retain the scanned receipt fiscal key", () => {
  const key = "9960440300123456:12345:987654321";
  const restored = parseOfflineOperation(JSON.parse(JSON.stringify(baseOperation({
    payload: { kind: "fuel", body: { ...fuelBody, source: "qr", ofdFiscalKey: key } },
  }))));
  assert.equal(restored.payload.kind, "fuel");
  assert.equal(restored.payload.body.ofdFiscalKey, key);
  assert.equal(restored.payload.body.source, "qr");
  assert.equal(safeParseOfflineOperation(baseOperation({
    payload: { kind: "fuel", body: { ...fuelBody, ofdFiscalKey: 42 as unknown as string } },
  })).success, false);
});

test("operation schema parses valid kinds and rejects corrupt records", () => {
  const fuel = parseOfflineOperation(baseOperation());
  assert.equal(fuel.payload.kind, "fuel");
  const symptom = parseOfflineOperation(baseOperation({
    date: "2026-11-05",
    payload: { kind: "symptom", note: "Стук", date: "2026-11-05", odometerKm: 77_000, zones: ["engine"] },
  }));
  assert.equal(symptom.payload.kind, "symptom");
  assert.equal(safeParseOfflineOperation({ ...baseOperation(), seq: 0 }).success, false);
  assert.equal(safeParseOfflineOperation({ ...baseOperation(), id: "not-a-uuid" }).success, false);
  assert.equal(safeParseOfflineOperation({ ...baseOperation(), date: "2026-02-30" }).success, false);
  assert.equal(safeParseOfflineOperation({ ...baseOperation(), extra: "secret" }).success, false);
  assert.equal(safeParseOfflineOperation({ ...baseOperation(), state: { status: "unknown" } }).success, false);
  assert.equal(safeParseOfflineOperation({ ...baseOperation(), state: { status: "pending", attempts: -1, nextAttemptAt: 0 } }).success, false);
  // Fuel kind must match category, and both operation and payload dates must agree.
  assert.equal(safeParseOfflineOperation({
    ...baseOperation(), payload: { kind: "expense", body: fuelBody },
  }).success, false);
  assert.equal(safeParseOfflineOperation({
    ...baseOperation(), date: "2026-12-11",
  }).success, false);
  assert.equal(safeParseOfflineOperation({
    ...baseOperation(),
    payload: { kind: "odometer", body: { odometerKm: 1, recordedDate: "2026-12-12" } },
  }).success, true);
  assert.equal(safeParseOfflineOperation({
    ...baseOperation(),
    payload: { kind: "odometer", body: { odometerKm: 0 } },
  }).success, false);
});

test("memory storage assigns seq, rejects duplicate ids and clears by user", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const first = baseOperation();
  const { seq: _seq, ...withoutSeq } = first;
  const added = await storage.add(withoutSeq);
  assert.equal(added.seq, 1);
  await assert.rejects(() => storage.add(withoutSeq));
  const second = await storage.add({ ...withoutSeq, id: generateIdempotencyKey(), userId: 8 });
  assert.equal(second.seq, 2);
  await storage.clearUser(7);
  assert.deepEqual((await storage.list()).map((op) => op.userId), [8]);
  await storage.clearAll();
  assert.deepEqual(await storage.list(), []);
});

test("switching accounts keeps the other account's unsent records until its sign-out", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const now = OTHER_ACCOUNT_RETENTION_MS * 2;
  const add = (userId: number, createdAt: number) => {
    const { seq: _seq, ...operation } = baseOperation({ userId, createdAt });
    return storage.add(operation);
  };
  const pending = await add(7, now);
  const failed = await add(7, now);
  await storage.update(markOperationFailed(failed, now, { code: "validation_error", message: "Проверьте поля." }));
  const synced = await add(7, now);
  await storage.update(markOperationSynced(synced, now));
  await add(7, now - OTHER_ACCOUNT_RETENTION_MS - 1);
  const own = await add(8, 0);
  const seqs = async () => (await storage.list()).map(({ seq }) => seq);

  await pruneOtherAccountsQueue(8, storage, now);
  assert.deepEqual(await seqs(), [pending.seq, failed.seq, own.seq]);
  const sent: number[] = [];
  await engineFor(storage, 8, async ({ userId }) => { sent.push(userId); }, () => now).drain();
  assert.deepEqual(sent, [8]);

  await clearOfflineQueueForUser(8, storage);
  assert.deepEqual(await seqs(), [pending.seq, failed.seq]);
});

test("a drain stops when another account takes over the session", async () => {
  const storage = new MemoryOfflineQueueStorage();
  let current = 7;
  const sent: string[] = [];
  const engine = new OfflineQueueEngine({
    storage,
    userId: 7,
    canSend: () => current === 7,
    send: async ({ id }) => {
      sent.push(id);
      current = 8;
    },
    now: () => 1_000,
  });
  const first = await enqueuePayload(engine, expensePayload());
  const second = await enqueuePayload(engine, expensePayload());
  await engine.drain();
  assert.deepEqual(sent, [first.id]);
  assert.deepEqual((await engine.list()).map(({ state }) => state.status), ["synced", "pending"]);

  current = 7;
  await engine.drain();
  assert.deepEqual(sent, [first.id, second.id]);
});

test("backoff is capped exponential with full jitter", () => {
  assert.equal(retryDelay(1, () => 0), 0);
  assert.equal(retryDelay(1, () => 0.5), 500);
  assert.equal(retryDelay(2, () => 0.5), 1_000);
  assert.equal(retryDelay(3, () => 0.5), 2_000);
  assert.equal(retryDelay(100, () => 0.999), Math.floor(RETRY_CAP_MS * 0.999));
  assert.equal(RETRY_BASE_MS, 1_000);
  const op = baseOperation();
  const retried = markOperationRetry(op, 10_000, () => 0.5, "Сеть");
  assert.equal(retried.state.status, "pending");
  if (retried.state.status === "pending") {
    assert.equal(retried.state.attempts, 1);
    assert.equal(retried.state.nextAttemptAt, 10_000 + 500);
    assert.equal(retried.state.lastError, "Сеть");
  }
  const failed = markOperationFailed(op, 12_000, { code: "validation_error", message: "Плохо", httpStatus: 400 });
  assert.equal(failed.state.status, "failed");
  assert.deepEqual(queueCounts([
    baseOperation({ state: pendingState(1) }),
    failed,
    baseOperation({ state: { status: "synced", syncedAt: 1 } }),
  ]), { pending: 1, failed: 1, synced: 1 });
  const reset = resetOperationForRetry(failed, 20_000);
  assert.equal(reset.state.status, "pending");
  if (reset.state.status === "pending") {
    assert.equal(reset.state.nextAttemptAt, 20_000);
    assert.equal(reset.state.attempts, 0);
  }
  assert.equal(reset.id, failed.id);
});

test("write error classifier distinguishes retryable, terminal and unknown errors", () => {
  assert.equal(isRetryableWriteError(new NetworkError("нет сети")), true);
  for (const status of [408, 429, 500, 502, 503]) {
    assert.equal(isRetryableWriteError(new ApiError(status, "http_" + status, "x")), true);
  }
  for (const status of [400, 401, 403, 404, 409, 413, 415, 422]) {
    assert.equal(isRetryableWriteError(new ApiError(status, "http_" + status, "x")), false);
  }
  assert.equal(isRetryableWriteError(new Error("boom")), false);

  assert.deepEqual(classifyQueueError(new NetworkError("Нет связи")), { retryable: true, message: "Нет связи" });
  assert.equal(classifyQueueError(new ApiError(429, "too_many", "Позже")).retryable, true);
  const unauthorized = classifyQueueError(new ApiError(401, "unauthorized", "Войдите"));
  assert.equal(unauthorized.retryable, false);
  if (!unauthorized.retryable) {
    assert.equal(unauthorized.httpStatus, 401);
    assert.match(unauthorized.message, /Войдите снова/);
  }
  const conflict = classifyQueueError(new ApiError(409, "symptom_already_saved", "Уже сохранено", "Idempotency-Key"));
  assert.deepEqual(conflict, {
    retryable: false, code: "symptom_already_saved", message: "Уже сохранено", httpStatus: 409,
  });
  const unknown = classifyQueueError(new Error("Неизвестная ошибка"));
  assert.deepEqual(unknown, { retryable: false, code: "unknown_error", message: "Неизвестная ошибка" });
});

test("drain keeps per-car order, runs cars independently and stays single-flight", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const now = () => 5_000;
  const calls: string[] = [];
  const releases: Array<() => void> = [];
  const hold = () => new Promise<void>((resolve) => { releases.push(resolve); });
  const engine = engineFor(storage, 7, async (operation) => {
    calls.push(`${operation.carId}:${operation.seq}`);
    if (operation.carId === 12) await hold();
    return { resultId: operation.seq * 10 };
  }, now);
  const first = await enqueuePayload(engine, expensePayload(), undefined, { carId: 12 });
  const second = await enqueuePayload(engine, expensePayload(), undefined, { carId: 12 });
  const otherCar = await enqueuePayload(engine, expensePayload(), undefined, { carId: 13 });
  const running = engine.drain();
  // Single-flight: a second drain joins the first instead of sending again.
  assert.equal(engine.drain(), running);
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Car 13 proceeds while car 12 waits on its first request.
  assert.deepEqual(calls, ["12:1", "13:3"]);
  releases.shift()?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, ["12:1", "13:3", "12:2"]);
  releases.shift()?.();
  await running;
  const ops = await engine.list();
  assert.deepEqual(ops.map((op) => op.state.status), ["synced", "synced", "synced"]);
  assert.equal(ops.find((op) => op.seq === first.seq)?.state.status, "synced");
  if (ops.find((op) => op.seq === first.seq)?.state.status === "synced") {
    assert.equal((ops.find((op) => op.seq === first.seq)!.state as { resultId?: number }).resultId, 10);
  }
  assert.ok(second.seq < otherCar.seq);
});

test("removing a queued op while another is in flight prevents sending or resurrecting it", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const sent: number[] = [];
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const engine = engineFor(storage, 7, async (operation) => {
    sent.push(operation.seq);
    if (operation.seq === 1) await hold;
    return { resultId: operation.seq * 10 };
  }, () => 5_000);
  const first = await enqueuePayload(engine, expensePayload());
  const second = await enqueuePayload(engine, expensePayload());
  const running = engine.drain();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, [1]);
  assert.equal(await engine.remove(second.seq), true);
  assert.equal(await engine.remove(first.seq), false);
  release();
  await running;
  const remaining = await engine.list();
  assert.deepEqual(remaining.map((operation) => operation.seq), [first.seq]);
  assert.equal(remaining[0]?.state.status, "synced");
  assert.deepEqual(sent, [1]);
});

test("confirming deletion cannot remove another operation or one already synced", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => ({ resultId: 10 }), () => 5_000);
  const operation = await enqueuePayload(engine, expensePayload());

  assert.equal(await engine.remove(operation.seq, "a-different-operation"), false);
  await engine.drain();

  assert.equal(await engine.remove(operation.seq, operation.id), false);
  assert.equal(await storage.remove(operation, true), false);
  assert.equal((await engine.list())[0]?.state.status, "synced");
});

test("next retry timer waits for each car's head operation", () => {
  const waitingHead = baseOperation({
    seq: 1, carId: 12,
    state: pendingState(1_000, { attempts: 1, nextAttemptAt: 30_000 }),
  });
  const waitingBehind = baseOperation({
    seq: 2, carId: 12,
    state: pendingState(2_000, { attempts: 0, nextAttemptAt: 2_000 }),
  });
  const otherCar = baseOperation({
    seq: 3, carId: 13,
    state: pendingState(3_000, { attempts: 0, nextAttemptAt: 8_000 }),
  });
  const failed = baseOperation({
    seq: 4, carId: 14,
    state: { status: "failed", code: "validation_error", message: "Проверьте", failedAt: 1_000 },
  });
  assert.equal(nextPendingDueAt([waitingBehind, otherCar, waitingHead, failed]), 8_000);
  assert.equal(nextPendingDueAt([waitingBehind, waitingHead]), 30_000);
  assert.equal(nextPendingDueAt([failed]), null);
});

test("terminal failure does not block later ops, retryable failure blocks the car until due", async () => {
  let clock = 10_000;
  const storage = new MemoryOfflineQueueStorage();
  const sent: number[] = [];
  let failMode: "terminal" | "retryable" | "ok" = "terminal";
  const engine = engineFor(storage, 7, async (operation) => {
    sent.push(operation.seq);
    if (operation.seq === 1) {
      if (failMode === "terminal") throw new ApiError(400, "validation_error", "Проверьте поля", "amountKopecks");
      if (failMode === "retryable") throw new ApiError(503, "internal_error", "Сервер занят");
    }
    return { resultId: operation.seq };
  }, () => clock, () => 0.5);
  await enqueuePayload(engine, expensePayload());
  await enqueuePayload(engine, expensePayload());
  await engine.drain();
  let ops = await engine.list();
  assert.deepEqual(sent, [1, 2]);
  assert.equal(ops[0]?.state.status, "failed");
  if (ops[0]?.state.status === "failed") {
    assert.equal(ops[0].state.code, "validation_error");
    assert.equal(ops[0].state.httpStatus, 400);
  }
  assert.equal(ops[1]?.state.status, "synced");

  // Manual retry uses the same id/payload and resets failed -> pending.
  const original = ops[0]!;
  const retried = await engine.retry(original.seq);
  assert.equal(retried?.state.status, "pending");
  assert.equal(retried?.id, original.id);
  assert.deepEqual(retried?.payload, original.payload);

  // Retryable error schedules backoff and blocks the next op on the same car.
  failMode = "retryable";
  sent.length = 0;
  await enqueuePayload(engine, expensePayload());
  await enqueuePayload(engine, expensePayload());
  await engine.drain();
  ops = await engine.list();
  assert.deepEqual(sent, [1]);
  const pending = ops[0]!;
  assert.equal(pending.state.status, "pending");
  if (pending.state.status === "pending") {
    assert.equal(pending.state.attempts, 1);
    assert.equal(pending.state.nextAttemptAt, 10_000 + 500);
    assert.equal(pending.state.lastError, "Не удалось отправить запись. Повторим автоматически.");
  }
  // Not due yet: nothing is sent.
  await engine.drain();
  assert.deepEqual(sent, [1]);
  // Force retries immediately even before nextAttemptAt.
  failMode = "ok";
  await engine.drain({ force: true });
  ops = await engine.list();
  assert.deepEqual(sent, [1, 1, 3, 4]);
  assert.ok(ops.every((op) => op.state.status === "synced"));
});

test("queue is scoped to its user and synced records prune without touching pending or failed", async () => {
  let clock = 100_000;
  const storage = new MemoryOfflineQueueStorage();
  const sent: string[] = [];
  const engine = engineFor(storage, 7, async (op) => {
    sent.push(op.id);
    return { resultId: 1 };
  }, () => clock);
  const otherEngine = engineFor(storage, 8, async () => ({}), () => clock);
  const mine = await enqueuePayload(engine, expensePayload());
  const theirs = await enqueuePayload(otherEngine, expensePayload());
  await engine.drain();
  assert.deepEqual(sent, [mine.id]);
  assert.equal((await otherEngine.list())[0]?.state.status, "pending");
  assert.equal((await storage.list()).find((op) => op.seq === theirs.seq)?.state.status, "pending");

  // Build 35 synced records plus one failed and one pending, then prune.
  for (let i = 0; i < SYNCED_MAX_RECORDS + 5; i++) {
    const op = await enqueuePayload(engine, expensePayload());
    clock += 10;
    await storage.update({
      ...op,
      state: { status: "synced", syncedAt: clock, resultId: i + 1 },
    });
  }
  const failed = await enqueuePayload(engine, expensePayload());
  await storage.update({ ...failed, state: { status: "failed", code: "e", message: "m", failedAt: clock } });
  const pending = await enqueuePayload(engine, expensePayload());
  clock += SYNCED_RETENTION_MS + 1;
  await engine.pruneSynced();
  const remaining = await engine.list();
  const synced = remaining.filter((op) => op.state.status === "synced");
  assert.equal(synced.length <= SYNCED_MAX_RECORDS, true);
  assert.equal(remaining.some((op) => op.seq === failed.seq), true);
  assert.equal(remaining.some((op) => op.seq === pending.seq), true);
  // Expired synced rows above the age cap are removed too.
  clock += SYNCED_RETENTION_MS;
  await engine.pruneSynced();
  assert.equal((await engine.list()).some((op) => op.state.status === "synced"), false);
  assert.equal((await engine.list()).some((op) => op.seq === failed.seq), true);
  assert.equal((await engine.list()).some((op) => op.seq === pending.seq), true);
  await engine.remove(failed.seq);
  assert.equal((await engine.list()).some((op) => op.seq === failed.seq), false);
});

test("send adapter uses stored idempotency keys and symptom form fields", async (t) => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    requests.push({ url, init });
    if (url.endsWith("/odometer")) {
      return Promise.resolve(Response.json({ reading: { id: 51 }, car: {} }, { status: 201 }));
    }
    if (url.endsWith("/symptoms")) return Promise.resolve(Response.json({ id: 61 }, { status: 201 }));
    return Promise.resolve(Response.json({ id: 41 }, { status: 201 }));
  });
  const expense = baseOperation({ payload: expensePayload("wash") });
  assert.deepEqual(await sendOfflineOperation(expense), { resultId: 41 });
  const odo = baseOperation({
    date: "2026-12-09",
    payload: { kind: "odometer", body: { odometerKm: 82_000, recordedDate: "2026-12-09" } },
  });
  assert.deepEqual(await sendOfflineOperation(odo), { resultId: 51 });
  const symptom = baseOperation({
    date: "2026-11-05",
    payload: { kind: "symptom", note: "Стук", date: "2026-11-05", odometerKm: 77_000, zones: ["engine", "brakes"] },
  });
  assert.deepEqual(await sendOfflineOperation(symptom), { resultId: 61 });

  assert.equal(new Headers(requests[0]!.init.headers).get("Idempotency-Key"), expense.id);
  assert.equal(new Headers(requests[1]!.init.headers).get("Idempotency-Key"), odo.id);
  assert.equal(JSON.parse(String(requests[1]!.init.body)).odometerKm, 82_000);
  assert.equal(new Headers(requests[2]!.init.headers).get("Idempotency-Key"), symptom.id);
  const form = requests[2]!.init.body as FormData;
  assert.equal(form.get("note"), "Стук");
  assert.equal(form.get("date"), "2026-11-05");
  assert.equal(form.get("odometerKm"), "77000");
  assert.deepEqual(form.getAll("zone"), ["engine", "brakes"]);
});

test("offline queue accepts every expense category including tires", async () => {
  const categories: ExpenseCategory[] = [
    "fuel", "service", "wash", "parking", "insurance", "tires", "other",
  ];
  const storage = new MemoryOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => ({}), () => 1_000);
  for (const category of categories) {
    const payload: OfflineQueuePayload = category === "fuel"
      ? { kind: "fuel", body: { ...fuelBody, category } }
      : { kind: "expense", body: { category, amountKopecks: 5_000_00, date: "2026-12-12" } };
    const parsed = safeParseOfflineOperation(baseOperation({ payload }));
    assert.equal(parsed.success, true, category);
    const operation = await enqueuePayload(engine, payload);
    assert.equal(operation.payload.kind === "expense" || operation.payload.kind === "fuel"
      ? operation.payload.body.category
      : null, category);
  }
  const tires = (await engine.list()).filter(
    (operation) => operation.payload.kind === "expense" && operation.payload.body.category === "tires",
  );
  assert.equal(tires.length, 1);
});

test("requeueUnauthorized re-arms 401 failures for the current user only", async () => {
  let clock = 10_000;
  const storage = new MemoryOfflineQueueStorage();
  const failing = engineFor(storage, 7, async () => {
    throw new ApiError(401, "unauthorized", "Войдите");
  }, () => clock);
  const autoFailed = await enqueuePayload(failing, expensePayload());
  const codeOnlyFailed = await enqueuePayload(failing, expensePayload());
  const validationFailed = await enqueuePayload(failing, expensePayload());
  const otherUser = engineFor(storage, 8, async () => {
    throw new ApiError(401, "unauthorized", "Войдите");
  }, () => clock);
  const theirs = await enqueuePayload(otherUser, expensePayload());
  await failing.drain();
  await otherUser.drain();

  const initial = await failing.list();
  const first = initial.find((operation) => operation.seq === autoFailed.seq);
  assert.equal(first?.state.status, "failed");
  if (first?.state.status === "failed") {
    assert.equal(first.state.httpStatus, 401);
    assert.equal(first.state.code, "unauthorized");
  }
  await storage.update({
    ...initial.find((operation) => operation.seq === codeOnlyFailed.seq)!,
    state: { status: "failed", code: "unauthorized", message: "Войдите снова", failedAt: clock },
  });
  await storage.update({
    ...initial.find((operation) => operation.seq === validationFailed.seq)!,
    state: { status: "failed", code: "validation_error", message: "Проверьте поля", httpStatus: 400, failedAt: clock },
  });

  const sent: number[] = [];
  const relogged = engineFor(storage, 7, async (operation) => {
    sent.push(operation.seq);
    return { resultId: operation.seq * 10 };
  }, () => clock);
  clock = 20_000;
  assert.equal(await relogged.requeueUnauthorized(), 2);
  const requeued = await relogged.list();
  for (const seq of [autoFailed.seq, codeOnlyFailed.seq]) {
    const operation = requeued.find((item) => item.seq === seq);
    assert.equal(operation?.state.status, "pending");
    if (operation?.state.status === "pending") assert.equal(operation.state.nextAttemptAt, 20_000);
  }
  assert.equal(requeued.find((item) => item.seq === validationFailed.seq)?.state.status, "failed");
  // Another user's expired write stays untouched for that user's own sign-in.
  assert.equal((await otherUser.list()).find((item) => item.seq === theirs.seq)?.state.status, "failed");

  await relogged.drain();
  const afterDrain = await relogged.list();
  for (const seq of [autoFailed.seq, codeOnlyFailed.seq]) {
    assert.equal(afterDrain.find((item) => item.seq === seq)?.state.status, "synced");
  }
  assert.equal(afterDrain.find((item) => item.seq === validationFailed.seq)?.state.status, "failed");
  assert.deepEqual(sent, [autoFailed.seq, codeOnlyFailed.seq]);
});

test("missing durable storage fails enqueue instead of faking a saved write", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: undefined });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  const storage = createOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => ({}), () => 1_000);
  await assert.rejects(
    () => enqueuePayload(engine, expensePayload()),
    (error: unknown) => error instanceof OfflineStorageUnavailableError &&
      error.message === OFFLINE_STORAGE_UNAVAILABLE_MESSAGE,
  );
  assert.deepEqual(await engine.list(), []);
  assert.equal(getErrorMessage(new OfflineStorageUnavailableError()), OFFLINE_STORAGE_UNAVAILABLE_MESSAGE);
  assert.match(OFFLINE_STORAGE_UNAVAILABLE_MESSAGE, /Не удалось сохранить на устройстве/);
});

test("IndexedDB open failure fails enqueue with the clear storage error", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open() {
        const request = {} as IDBOpenDBRequest;
        queueMicrotask(() => request.onerror?.(new Event("error")));
        return request;
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  const storage = createOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => ({}), () => 1_000);
  await assert.rejects(
    () => enqueuePayload(engine, expensePayload()),
    (error: unknown) => error instanceof OfflineStorageUnavailableError,
  );
});

test("a lost expense response survives queue restart with the same car, key and body", async (t) => {
  const storage = new MemoryOfflineQueueStorage();
  const requests: Array<{ url: string; key: string | null; body: string }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, key: new Headers(init.headers).get("Idempotency-Key"), body: String(init.body) });
    if (requests.length === 1) throw new TypeError("connection lost after commit");
    return Response.json({ id: 41 }, { status: 200 });
  });

  const first = engineFor(storage, 7, sendOfflineOperation, () => 1_000);
  const operation = await enqueuePayload(first, expensePayload("wash"));
  await first.drain();
  assert.equal((await first.list())[0]?.state.status, "pending");

  const restarted = engineFor(storage, 7, sendOfflineOperation, () => 2_000);
  await restarted.drain();
  await restarted.drain();
  assert.equal(requests.length, 2);
  assert.equal(requests[0]?.key, operation.id);
  assert.match(requests[0]!.url, /\/cars\/12\/expenses$/);
  assert.deepEqual(requests[1], requests[0]);
  const state = (await restarted.list())[0]!.state;
  assert.equal(state.status, "synced");
  assert.equal(state.resultId, 41);
});

test("a durable enqueue succeeds even if the post-write refresh fails", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => ({}), () => 1000);
  const originalList = storage.list.bind(storage);
  storage.list = async () => { throw new Error("tab closed during refresh"); };
  const added = await enqueuePayload(engine, expensePayload());
  assert.deepEqual(await originalList(), [added]);
});

test("stale tabs cannot restore removed entries, replace other identities, or undo successful sync", async () => {
  const storage = new MemoryOfflineQueueStorage();
  const engine = engineFor(storage, 7, async () => ({ resultId: 42 }), () => 1000);
  const stale = await enqueuePayload(engine, expensePayload());
  const mismatch = { ...stale, id: generateIdempotencyKey() };
  assert.equal(await storage.update(mismatch), false);
  assert.equal(await storage.remove(mismatch), false);
  assert.deepEqual(await storage.list(), [stale]);
  await engine.drain();
  assert.equal(await storage.update(stale), false);
  assert.equal((await storage.list())[0]?.state.status, "synced");
  await engine.remove(stale.seq);
  assert.equal(await storage.update(stale), false);
  assert.deepEqual(await storage.list(), []);
});

test("offline queue round trips historical FX and rejects contradictory totals", () => {
  const exchange = { currency: "USD", amountMinor: 1000, rateMicros: 950000 };
  const body = { ...fuelBody, amountKopecks: 950, ledgerCurrency: "EUR", exchange };
  const operation = baseOperation({ payload: { kind: "fuel", body } });
  assert.deepEqual(parseOfflineOperation(JSON.parse(JSON.stringify(operation))).payload, operation.payload);
  for (const override of [{ amountKopecks: 949 }, { ledgerCurrency: "USD" }, { ledgerCurrency: "XXX" },
    { exchange: { ...exchange, rateMicros: 0 } }, { exchange: { ...exchange, extra: true } }]) {
    assert.equal(safeParseOfflineOperation({
      ...operation, payload: { kind: "fuel", body: { ...body, ...override } },
    }).success, false);
  }
});
