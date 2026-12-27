import assert from "node:assert/strict";
import { test } from "node:test";
import {
  budgetSnapshotLimit, clearBudgetSnapshotsForUser, compareBudgetPeriod, loadBudgetSnapshots, removeBudgetSnapshot,
  saveBudgetSnapshot,
} from "./forecast-accuracy.ts";

const scope = { userId: 1, carId: 10, currency: "RUB" };
const period = { from: "2026-01-15", until: "2026-02-14", expectedKopecks: 100_000 };
type Month = NonNullable<ReturnType<Parameters<typeof compareBudgetPeriod>[3]["get"]>>;
const entry = (date: string, amountKopecks: number) => ({ date, amountKopecks, ledgerCurrency: "RUB", category: "fuel" as const });
const month = (items: Month["items"] = [], loadedOn = "2026-02-15") => ({ loadedOn, items });

test("uses only the same dates from covered ledger months and subtracts refunds", () => {
  const ledger = new Map([
    ["2026-01", month([entry("2026-01-14", 800_000), entry("2026-01-15", 80_000)])],
    ["2026-02", month([entry("2026-02-14", 40_000), { ...entry("2026-02-14", 10_000), refundOfExpenseId: 1 },
      entry("2026-02-15", 900_000)])],
  ]);
  assert.deepEqual(compareBudgetPeriod(period, "2026-02-15", "RUB", ledger), {
    status: "compared", actual: 110_000, variance: 10_000,
  });
});

test("requires a closed period and both ledger months loaded after it closed", () => {
  const ledger = new Map([["2026-01", month()]]);
  assert.equal(compareBudgetPeriod(period, "2026-02-14", "RUB", ledger).status, "open");
  assert.equal(compareBudgetPeriod(period, "2026-02-15", "RUB", ledger).status, "unavailable");
  ledger.set("2026-02", month([], "2026-02-14"));
  assert.equal(compareBudgetPeriod(period, "2026-02-15", "RUB", ledger).status, "unavailable");
  ledger.set("2026-02", month());
  assert.deepEqual(compareBudgetPeriod({ ...period, expectedKopecks: 0 }, "2026-02-15", "RUB", ledger), {
    status: "compared", actual: 0, variance: 0,
  });
});

test("an unexpected repair stays outside the variance for a saved running budget", () => {
  const day = "2026-01-15";
  const runningBudget = { ...period, expectedKopecks: 10_000, coverage: { maintenanceIds: [], templateIds: [], seasonalTires: false } };
  const ledger = new Map([
    ["2026-01", month([entry(day, 10_000), { ...entry(day, 25_000), category: "service" }])],
    ["2026-02", month()],
  ]);
  assert.deepEqual(compareBudgetPeriod(runningBudget, "2026-02-15", "RUB", ledger), {
    status: "compared", actual: 10_000, variance: 0, excluded: 25_000,
  });
});

test("counts frozen plan and recurring links, seasonal tires, and their refunds only once", () => {
  const day = "2026-01-15";
  const scoped = { ...period, coverage: { maintenanceIds: [4], templateIds: [7], seasonalTires: true } };
  const ledger = new Map([
    ["2026-01", month([
      { ...entry(day, 30_000), category: "service", budgetMaintenanceId: 4, budgetTemplateId: 7 },
      { ...entry(day, 10_000), category: "service", budgetMaintenanceId: 4, refundOfExpenseId: 1 },
      { ...entry(day, 40_000), category: "insurance", budgetTemplateId: 7 },
      { ...entry(day, 40_000), category: "tires" },
      { ...entry(day, 20_000), category: "parking", budgetTemplateId: 99 },
    ])],
    ["2026-02", month()],
  ]);
  assert.deepEqual(compareBudgetPeriod(scoped, "2026-02-15", "RUB", ledger), {
    status: "compared", actual: 100_000, variance: 0, excluded: 20_000,
  });
});

test("monthly precision requires the full calendar month and amounts require the ledger currency", () => {
  const ledger = new Map([
    ["2026-01", month([{ ...entry("2026-01-01", 50_000), datePrecision: "month" }])],
    ["2026-02", month()],
  ]);
  assert.equal(compareBudgetPeriod(period, "2026-02-15", "RUB", ledger).status, "incomparable");
  const january = { ...period, from: "2026-01-01", until: "2026-01-31" };
  assert.deepEqual(compareBudgetPeriod(january, "2026-02-15", "RUB", ledger), {
    status: "compared", actual: 50_000, variance: -50_000,
  });
  assert.equal(compareBudgetPeriod(january, "2026-02-15", "EUR", ledger).status, "incomparable");
});

test("saves frozen originals, retains the latest budgets and isolates account, car and currency", t => {
  const data = new Map<string, string>();
  const storage = {
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let now = Date.now();
  t.mock.method(Date, "now", () => now++);
  const draft = { ...period, coverage: { maintenanceIds: [4], templateIds: [7], seasonalTires: false } };
  const id = saveBudgetSnapshot(scope, [draft]);
  draft.expectedKopecks = 70_000;
  draft.coverage.maintenanceIds.push(12);
  const updated = saveBudgetSnapshot(scope, [draft]);
  assert.deepEqual(loadBudgetSnapshots(scope).map(item => [item.id, item.periods[0]?.expectedKopecks]), [
    [updated, 70_000], [id, 100_000],
  ]);
  assert.deepEqual(loadBudgetSnapshots(scope).find(item => item.id === id)?.periods[0]?.coverage?.maintenanceIds, [4]);

  const otherScopes = [{ ...scope, userId: 2 }, { ...scope, carId: 11 }, { ...scope, currency: "EUR" }];
  for (const other of otherScopes) {
    assert.deepEqual(loadBudgetSnapshots(other), []);
    saveBudgetSnapshot(other, [draft]);
  }
  for (let i = 0; i < budgetSnapshotLimit; i++) saveBudgetSnapshot(scope, [draft]);
  assert.equal(loadBudgetSnapshots(scope).length, budgetSnapshotLimit);
  assert.equal(data.size, budgetSnapshotLimit + otherScopes.length);
  assert.ok(!loadBudgetSnapshots(scope).some(item => item.id === id));
  removeBudgetSnapshot(scope, loadBudgetSnapshots(scope)[0]!.id);
  assert.equal(loadBudgetSnapshots(scope).length, budgetSnapshotLimit - 1);
  clearBudgetSnapshotsForUser(scope.userId);
  assert.equal(data.size, 1);
  assert.equal(loadBudgetSnapshots(otherScopes[0]!).length, 1);
});
