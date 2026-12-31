import assert from "node:assert/strict";
import test from "node:test";
import type { CreateExpenseRequest, Expense } from "@shared/types";
import { ApiError } from "../../lib/api.ts";
import type { OfflineOperation } from "../../lib/offline-queue-model.ts";
import { executeSaveExpense, type SaveExpenseDeps } from "./saveExpense.ts";

function makeExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 1,
    category: "fuel",
    amountKopecks: 200_000,
    date: "2026-04-01",
    liters: 35,
    odometerKm: 50_000,
    comment: "",
    source: "manual",
    isFullTank: true,
    missedPrevious: false,
    tankStatus: "full",
    attachmentCount: 0,
    createdAt: "2026-04-01T10:00:00Z",
    updatedAt: "2026-04-01T10:00:00Z",
    ...overrides,
  };
}

function makeBody(overrides: Partial<CreateExpenseRequest> = {}): CreateExpenseRequest {
  return {
    category: "fuel",
    amountKopecks: 200_000,
    date: "2026-04-01",
    liters: 35,
    comment: "",
    source: "manual",
    ...overrides,
  };
}

function makeQueuedOperation(id: string): OfflineOperation {
  return {
    seq: 1,
    id,
    userId: 1,
    carId: 7,
    carName: "Test Car",
    createdAt: 1_775_037_600_000,
    date: "2026-04-01",
    payload: { kind: "fuel", body: makeBody() },
    state: { status: "pending", attempts: 0, nextAttemptAt: 0 },
  };
}

function makeDeps(overrides: Partial<SaveExpenseDeps> = {}): SaveExpenseDeps {
  return {
    isOnline: true,
    createExpense: async () => makeExpense({ id: 99 }),
    updateExpense: async () => makeExpense({ id: 99 }),
    enqueueExpense: async ({ id }) => makeQueuedOperation(id),
    ...overrides,
  };
}

test("an online correction goes through anomaly checks and durable replacement before any POST", async () => {
  const original = makeQueuedOperation("original");
  original.state = { status: "failed", failedAt: 100, code: "validation_error", message: "Check", httpStatus: 400 };
  let writes = 0;
  const deps = makeDeps({
    createExpense: async () => { writes++; return makeExpense(); },
    enqueueExpense: async ({ replacementFor, id }) => {
      assert.equal(replacementFor, original);
      return makeQueuedOperation(id);
    },
  });
  const command = {
    mode: "add", body: makeBody(), idempotencyKey: "replacement", carId: 7, carName: original.carName,
    replacementFor: original, recentExpenses: [makeExpense()],
  } as const;
  const warning = await executeSaveExpense(command, deps);
  assert.ok(warning.kind === "needsConfirmation");
  const confirmed = { ...command, confirmedAnomalySignature: warning.signature };
  const saved = await executeSaveExpense(confirmed, deps);
  assert.ok(saved.kind === "queued" && saved.operation.id === "replacement");
  const failed = await executeSaveExpense(confirmed, { ...deps, enqueueExpense: async () => { throw new Error("Storage failed"); } });
  assert.equal(failed.kind, "rejected");
  assert.equal(writes, 0);
});

test("executeSaveExpense requires confirmation for anomalies and proceeds once confirmed", async () => {
  let created = 0;
  const recent = [makeExpense({ id: 1, date: "2026-04-01", amountKopecks: 200_000 })];
  const deps = makeDeps({
    createExpense: async () => {
      created++;
      return makeExpense({ id: 42 });
    },
  });

  const first = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "key-1",
      carId: 7,
      carName: "Test Car",
      recentExpenses: recent,
    },
    deps,
  );
  assert.equal(first.kind, "needsConfirmation");
  assert.equal(created, 0);
  if (first.kind !== "needsConfirmation") return;
  assert.equal(first.warnings.some((warning) => warning.kind === "possible_duplicate"), true);

  const second = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "key-1",
      carId: 7,
      carName: "Test Car",
      recentExpenses: recent,
      confirmedAnomalySignature: first.signature,
    },
    deps,
  );
  assert.equal(second.kind, "saved");
  assert.equal(created, 1);

  const replayed = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "key-1",
      carId: 7,
      carName: "Test Car",
      recentExpenses: recent,
      skipAnomalyCheck: true,
    },
    deps,
  );
  assert.equal(replayed.kind, "saved");
  assert.equal(created, 2);
});

test("executeSaveExpense queues offline adds when queueable and blocks when attachment/unqueueable", async () => {
  let enqueued = 0;
  const deps = makeDeps({
    isOnline: false,
    enqueueExpense: async ({ id }) => {
      enqueued++;
      return makeQueuedOperation(id);
    },
  });

  const queued = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "offline-1",
      carId: 7,
      carName: "Test Car",
    },
    deps,
  );
  assert.equal(queued.kind, "queued");
  assert.equal(enqueued, 1);

  const blocked = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "offline-2",
      carId: 7,
      carName: "Test Car",
      queueable: false,
    },
    deps,
  );
  assert.equal(blocked.kind, "offlineBlocked");

  const storageError = new Error("IndexedDB quota exceeded");
  const offlineQueueFailed = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "offline-3",
      carId: 7,
      carName: "Test Car",
    },
    makeDeps({
      isOnline: false,
      enqueueExpense: async () => {
        throw storageError;
      },
    }),
  );
  assert.equal(offlineQueueFailed.kind, "rejected");
  if (offlineQueueFailed.kind === "rejected") {
    assert.equal(offlineQueueFailed.error, storageError);
  }
});

test("executeSaveExpense queues retryable network failures and returns rejected for 4xx", async () => {
  let enqueued = 0;
  const networkFailure = new ApiError(503, "unavailable", "server busy");
  const retryableDeps = makeDeps({
    createExpense: async () => {
      throw networkFailure;
    },
    enqueueExpense: async ({ id, afterFailure }) => {
      enqueued++;
      assert.equal(afterFailure, networkFailure);
      return makeQueuedOperation(id);
    },
  });

  const queued = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "retry-1",
      carId: 7,
      carName: "Test Car",
    },
    retryableDeps,
  );
  assert.equal(queued.kind, "queued");
  assert.equal(enqueued, 1);

  const unqueueable = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "retry-2",
      carId: 7,
      carName: "Test Car",
      queueable: false,
    },
    retryableDeps,
  );
  assert.equal(unqueueable.kind, "retryable");

  const rejected = await executeSaveExpense(
    {
      mode: "add",
      body: makeBody(),
      idempotencyKey: "reject-1",
      carId: 7,
      carName: "Test Car",
    },
    makeDeps({
      createExpense: async () => {
        throw new ApiError(422, "validation_error", "invalid");
      },
    }),
  );
  assert.equal(rejected.kind, "rejected");
});

test("executeSaveExpense checks anomalies on edit and classifies 5xx vs 4xx", async () => {
  const recent = [
    makeExpense({ id: 1, category: "fuel", amountKopecks: 100_000, date: "2026-03-01" }),
    makeExpense({ id: 2, category: "fuel", amountKopecks: 100_000, date: "2026-03-10" }),
    makeExpense({ id: 3, category: "fuel", amountKopecks: 100_000, date: "2026-03-20" }),
  ];

  const guarded = await executeSaveExpense(
    {
      mode: "edit",
      id: 4,
      body: { amountKopecks: 500_000 },
      anomalyCheck: { category: "fuel", amountKopecks: 500_000, date: "2026-04-01", liters: 35 },
      recentExpenses: recent,
    },
    makeDeps(),
  );
  assert.equal(guarded.kind, "needsConfirmation");

  const serverFail = await executeSaveExpense(
    {
      mode: "edit",
      id: 4,
      body: { amountKopecks: 100_000 },
    },
    makeDeps({
      updateExpense: async () => {
        throw new ApiError(503, "unavailable", "boom");
      },
    }),
  );
  assert.equal(serverFail.kind, "retryable");
});
