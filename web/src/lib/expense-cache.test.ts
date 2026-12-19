import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import type { Expense, ExpenseListResponse } from "@shared/types";
import { createCarScope } from "./car-scope.ts";
import { cacheCreatedExpenses, expensesOptions, queryKeys, summaryOptions, type SummarySnapshot } from "./queries.ts";

const scope = createCarScope(1, 7);
const month = "2026-12";
const list = scope.key(queryKeys.expenses(month));
const summary = scope.key(queryKeys.summary(month));

function expense(id: number, day = "03"): Expense {
  return {
    id, date: `${month}-${day}`, category: "wash", amountKopecks: 88801,
    liters: null, odometerKm: null, isFullTank: true, missedPrevious: false,
    comment: "", source: "manual", attachmentCount: 0, createdAt: "", updatedAt: "",
  };
}

function seed(items: Expense[]) {
  const qc = new QueryClient();
  qc.setQueryData(queryKeys.session, { user: { id: 1 } });
  qc.setQueryData(summary, {
    month, entryCount: items.length, totalKopecks: items.length * 88801, recentExpenses: items.slice(0, 5),
  });
  return qc;
}

test("month and summary placeholders stay scoped to the same car and account", () => {
  const monthScope = createCarScope(1, 7);
  const otherCar = createCarScope(1, 8);
  const otherUser = createCarScope(2, 7);
  const previousExpenses: ExpenseListResponse = { items: [expense(1)] };
  const previousSummary = { month, entryCount: 1, totalKopecks: 88801 } as SummarySnapshot;
  type Placeholder<T> = (data: T | undefined, query: { queryKey: readonly unknown[] } | undefined) => T | undefined;
  const expensesPlaceholder = expensesOptions(monthScope, "2026-11").placeholderData as Placeholder<ExpenseListResponse>;
  const summaryPlaceholder = summaryOptions(monthScope, "2026-11").placeholderData as Placeholder<SummarySnapshot>;
  const previousExpensesQuery = { queryKey: monthScope.key(queryKeys.expenses(month)) };
  const previousSummaryQuery = { queryKey: monthScope.key(queryKeys.summary(month)) };

  assert.equal(
    expensesPlaceholder(previousExpenses, previousExpensesQuery),
    previousExpenses,
  );
  assert.equal(
    summaryPlaceholder(previousSummary, previousSummaryQuery),
    previousSummary,
  );
  assert.equal(
    expensesPlaceholder(previousExpenses, { queryKey: otherCar.key(queryKeys.expenses(month)) }),
    undefined,
  );
  assert.equal(
    summaryPlaceholder(previousSummary, { queryKey: otherCar.key(queryKeys.summary(month)) }),
    undefined,
  );
  assert.equal(
    expensesPlaceholder(previousExpenses, { queryKey: otherUser.key(queryKeys.expenses(month)) }),
    undefined,
  );
  assert.equal(
    summaryPlaceholder(previousSummary, { queryKey: otherUser.key(queryKeys.summary(month)) }),
    undefined,
  );
  assert.equal(expensesPlaceholder(undefined, previousExpensesQuery), undefined);
  assert.equal(summaryPlaceholder(undefined, previousSummaryQuery), undefined);
  assert.equal(expensesPlaceholder(previousExpenses, undefined), undefined);
  assert.equal(summaryPlaceholder(previousSummary, undefined), undefined);

  const yearPlaceholder = summaryOptions(monthScope, "2026-12", "year").placeholderData as Placeholder<SummarySnapshot>;
  assert.equal(
    yearPlaceholder(previousSummary, { queryKey: monthScope.key(queryKeys.summary("2026-12", "all")) }),
    undefined,
  );
  assert.equal(
    yearPlaceholder(previousSummary, { queryKey: monthScope.key(queryKeys.summary("2025-12", "year")) }),
    previousSummary,
  );
});

test("confirmed expense is visible before refresh, without duplicate totals on replay", async () => {
  const qc = seed([expense(5, "04"), expense(4), expense(3), expense(2), expense(1)]);
  const saved = expense(6);
  let canceled = false;
  const stale = qc.fetchQuery({
    queryKey: summary,
    queryFn: ({ signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        canceled = true;
        resolve({ entryCount: 0 });
      });
    }),
  });
  await cacheCreatedExpenses(qc, scope, [saved]);
  await stale;
  assert.ok(canceled);
  await cacheCreatedExpenses(qc, scope, [saved]);
  const overview = qc.getQueryData<SummarySnapshot>(summary)!;
  assert.equal(overview.entryCount, 5);
  assert.equal(overview.totalKopecks, 444005);
  assert.equal(overview.overviewTotalKopecks, 532806);
  assert.deepEqual(overview.recentExpenses?.map((item) => item.id), [5, 6, 4, 3, 2]);
  assert.deepEqual(qc.getQueryData<ExpenseListResponse>(list)?.items.map((item) => item.id), [5, 6, 4, 3, 2, 1]);
});

test("a truncated preview never replaces the full journal or double counts an older replay", async () => {
  const items = [6, 5, 4, 3, 2, 1].map((id) => expense(id));
  const qc = seed(items);
  const snapshot = qc.getQueryData(summary);
  await cacheCreatedExpenses(qc, scope, [expense(1)]);
  assert.equal(qc.getQueryData(summary), snapshot);
  assert.equal(qc.getQueryData(list), undefined);
  qc.setQueryData(list, { items });
  await cacheCreatedExpenses(qc, scope, [expense(7, "01")]);
  assert.deepEqual(qc.getQueryData<ExpenseListResponse>(list)?.items.at(-1), expense(7, "01"));
  assert.equal(qc.getQueryData(summary), snapshot);
});

test("expense responses cannot populate a different month, car or account", async () => {
  const qc = seed([]);
  const snapshot = qc.getQueryData(summary);
  await cacheCreatedExpenses(qc, createCarScope(1, 8), [expense(1)]);
  await cacheCreatedExpenses(qc, scope, [{ ...expense(2), date: "2026-11-01" }]);
  qc.setQueryData(queryKeys.session, { user: { id: 2 } });
  await cacheCreatedExpenses(qc, scope, [expense(3)]);
  assert.equal(qc.getQueryData(summary), snapshot);
  assert.equal(qc.getQueryData(list), undefined);
});

test("a confirmed receipt includes every row once even if only five are visible", async () => {
  const qc = seed([expense(1)]);
  const items = Array.from({ length: 8 }, (_, index) => expense(index + 2));
  await cacheCreatedExpenses(qc, scope, items);
  await cacheCreatedExpenses(qc, scope, items.map((entry) => ({ ...entry })));
  const overview = qc.getQueryData<SummarySnapshot>(summary)!;
  assert.equal(overview.overviewTotalKopecks, 9 * 88801);
  assert.deepEqual(overview.recentExpenses?.map((item) => item.id), [9, 8, 7, 6, 5]);
  assert.equal(qc.getQueryData<ExpenseListResponse>(list)?.items.length, 9);
});

test("non-recurring expenses bump the optimistic one-off total once", async () => {
  const qc = seed([expense(1)]);
  qc.setQueryData<SummarySnapshot>(summary, (data) => ({
    ...data!,
    monthlyNorm: {
      regularKopecks: 2_000_000, reserveKopecks: 200_000, oneOffKopecks: 50_000,
      totalKopecks: 2_200_000, historyMonths: 12,
    },
  }));
  const service = { ...expense(2), category: "service" as const, amountKopecks: 140_000 };
  await cacheCreatedExpenses(qc, scope, [service]);
  await cacheCreatedExpenses(qc, scope, [service]);
  let overview = qc.getQueryData<SummarySnapshot>(summary)!;
  assert.equal(overview.monthlyNorm?.oneOffKopecks, 190_000);
  assert.equal(overview.overviewTotalKopecks, 228_801);
  const wash = { ...expense(3), category: "wash" as const, amountKopecks: 24_000 };
  await cacheCreatedExpenses(qc, scope, [wash]);
  overview = qc.getQueryData<SummarySnapshot>(summary)!;
  assert.equal(overview.monthlyNorm?.oneOffKopecks, 190_000);
  assert.equal(overview.overviewTotalKopecks, 252_801);
});

test("a confirmed expense clears the reconciliation even outside the five latest rows", async () => {
  for (const date of ["01", "31"]) {
    const qc = seed([6, 5, 4, 3, 2, 1].map((id) => expense(id)));
    qc.setQueryData<SummarySnapshot>(summary, (data) => ({ ...data!, reconciledAt: "2026-12-10T14:30:00Z" }));
    await cacheCreatedExpenses(qc, scope, [expense(7, date)]);
    assert.equal(qc.getQueryData<SummarySnapshot>(summary)?.reconciledAt, undefined);
  }
});
