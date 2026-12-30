import assert from "node:assert/strict";
import test from "node:test";
import type { ExpenseTemplate } from "@shared/types";
import { fromMetric, toMetric } from "../lib/regional.ts";
import {
  buildEmptyExpenseTemplates,
  buildServicePlanPreset,
  buildServicePlanSubmission,
  getServicePlanTemplates,
  latestOtherMonth,
  resolveExpensesEmptyActions,
  resolveExpensesEmptyState,
  resolveHomeEmptyState,
  resolveServiceEmptyActions,
  resolveServiceEmptyState,
} from "./empty-states.ts";

test("resolveHomeEmptyState distinguishes offline, error, loading, read-only, first run, and empty month", () => {
  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: true,
      canWrite: true,
      hasMonth: false,
      monthHasEntries: false,
      hasHistory: false,
      hasQueuedEntries: false,
      allFirstUseLoaded: false,
      hasMissingData: true,
      hasRetryableError: false,
      hasLoading: true,
      hasPausedOffline: false,
    }),
    { status: "loading", empty: null, effectiveHistory: false },
  );

  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: true,
      canWrite: true,
      hasMonth: false,
      monthHasEntries: false,
      hasHistory: false,
      hasQueuedEntries: false,
      allFirstUseLoaded: false,
      hasMissingData: true,
      hasRetryableError: true,
      hasLoading: false,
      hasPausedOffline: false,
    }),
    { status: "error", empty: null, effectiveHistory: false },
  );

  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: false,
      canWrite: true,
      hasMonth: false,
      monthHasEntries: false,
      hasHistory: false,
      hasQueuedEntries: false,
      allFirstUseLoaded: false,
      hasMissingData: true,
      hasRetryableError: false,
      hasLoading: false,
      hasPausedOffline: true,
    }),
    { status: "offline", empty: null, effectiveHistory: false },
  );

  // First run for writable car (all first-use queries loaded, no history)
  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: true,
      canWrite: true,
      hasMonth: true,
      monthHasEntries: false,
      hasHistory: false,
      hasQueuedEntries: false,
      allFirstUseLoaded: true,
      hasMissingData: false,
      hasRetryableError: false,
      hasLoading: false,
      hasPausedOffline: false,
    }),
    { status: null, empty: "first_write", effectiveHistory: false },
  );

  // First run for read-only / archived car must not show write onboarding
  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: true,
      canWrite: false,
      hasMonth: true,
      monthHasEntries: false,
      hasHistory: false,
      hasQueuedEntries: false,
      allFirstUseLoaded: true,
      hasMissingData: false,
      hasRetryableError: false,
      hasLoading: false,
      hasPausedOffline: false,
    }),
    { status: null, empty: "first_readonly", effectiveHistory: false },
  );

  // Empty month when prior history exists (never resets to first run)
  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: true,
      canWrite: true,
      hasMonth: true,
      monthHasEntries: false,
      hasHistory: true,
      hasQueuedEntries: false,
      allFirstUseLoaded: true,
      hasMissingData: false,
      hasRetryableError: false,
      hasLoading: false,
      hasPausedOffline: false,
    }),
    { status: null, empty: "empty_month", effectiveHistory: true },
  );

  // Queued offline entry counts as existing history for this car
  assert.deepEqual(
    resolveHomeEmptyState({
      isOnline: false,
      canWrite: true,
      hasMonth: true,
      monthHasEntries: false,
      hasHistory: false,
      hasQueuedEntries: true,
      allFirstUseLoaded: true,
      hasMissingData: false,
      hasRetryableError: false,
      hasLoading: false,
      hasPausedOffline: false,
    }),
    { status: null, empty: "empty_month", effectiveHistory: true },
  );
});

test("resolveServiceEmptyState separates offline with no data from loaded empty list, error, loading, read-only, and actionable", () => {
  assert.equal(resolveServiceEmptyState({ hasData: false, isPending: false, isError: true, isOnline: true, canWrite: true }), "error");
  // Offline with no cached data must show unavailable status, NOT empty-history copy
  assert.equal(resolveServiceEmptyState({ hasData: false, isPending: true, isError: false, isPaused: true, isOnline: false, canWrite: true }), "offline_unavailable");
  assert.equal(resolveServiceEmptyState({ hasData: false, isPending: false, isError: false, isPaused: true, isOnline: false, canWrite: true }), "offline_unavailable");
  assert.equal(resolveServiceEmptyState({ hasData: false, isPending: true, isError: false, isOnline: true, canWrite: true }), "loading");
  // Loaded empty list differentiates read-only, offline_empty, and actionable
  assert.equal(resolveServiceEmptyState({ hasData: true, isPending: false, isError: false, isOnline: true, canWrite: false }), "readonly");
  assert.equal(resolveServiceEmptyState({ hasData: true, isPending: false, isError: false, isOnline: false, canWrite: true }), "offline_empty");
  assert.equal(resolveServiceEmptyState({ hasData: true, isPending: false, isError: false, isOnline: true, canWrite: true }), "actionable");

  assert.deepEqual(resolveServiceEmptyActions({ role: "owner", isOnline: true }), {
    canAddTask: true,
    canRecordWork: true,
    canUploadWorkOrder: true,
    canCheckEstimate: true,
  });
  assert.deepEqual(resolveServiceEmptyActions({ role: "editor", isOnline: true }), {
    canAddTask: true,
    canRecordWork: true,
    canUploadWorkOrder: false,
    canCheckEstimate: true,
  });
  assert.deepEqual(resolveServiceEmptyActions({ role: "guest", isOnline: true }), {
    canAddTask: false,
    canRecordWork: false,
    canUploadWorkOrder: false,
    canCheckEstimate: false,
  });
  assert.deepEqual(resolveServiceEmptyActions({ role: "owner", isOnline: false }), {
    canAddTask: false,
    canRecordWork: false,
    canUploadWorkOrder: false,
    canCheckEstimate: false,
  });

  const templates = getServicePlanTemplates();
  assert.equal(templates.length, 4);
  assert.ok(templates.every((item) => item.title.length > 0 && item.intervalMonths >= 6));
});

test("a one-time task can have a first deadline without a recurring interval", () => {
  const input = {
    title: "Wipers", isEdit: false, period: "once" as const, months: "", km: "",
    unknownHistory: false, carOdometerKm: 0, dueDate: "2027-06-15",
  };
  const task = { kind: "service", title: input.title };
  assert.deepEqual(buildServicePlanSubmission(input), { ok: true, body: { ...task, dueDate: input.dueDate } });
  assert.deepEqual(buildServicePlanSubmission({ ...input, dueDate: "" }), { ok: true, body: { ...task, unscheduled: true } });
  assert.equal(buildServicePlanSubmission({ ...input, dueDate: "2027-02-30" }).ok, false);
});

test("a service interval entered in miles respects the metric limits after conversion", () => {
  const submit = (miles: string) => buildServicePlanSubmission({
    title: "Oil", isEdit: false, period: "km", months: "", km: toMetric(miles, "mi"),
    unknownHistory: false, carOdometerKm: 84_312, dueDate: "",
  });
  for (const intervalKm of [100, 10_000, 500_000]) {
    assert.deepEqual(submit(fromMetric(String(intervalKm), "mi")), {
      ok: true, body: { kind: "service", title: "Oil", intervalKm },
    });
  }
  for (const miles of ["61", "310686", "invalid"]) assert.equal(submit(miles).ok, false);
});

test("service plan presets preserve mileage intervals and omit custom dueDate unless unknownHistory is active", () => {
  const oil = getServicePlanTemplates().find((item) => item.id === "oil_change")!;
  const withOdo = buildServicePlanPreset(oil, 52_000, true);
  assert.equal(withOdo.period, "both");
  assert.equal(withOdo.months, "12");
  assert.equal(withOdo.km, "10000");
  assert.equal(withOdo.unknownHistory, true);

  const submittedBoth = buildServicePlanSubmission({
    title: withOdo.title,
    isEdit: false,
    period: withOdo.period,
    months: withOdo.months,
    km: withOdo.km,
    unknownHistory: true,
    dueDate: "2027-06-15",
    carOdometerKm: 52_000,
  });
  assert.equal(submittedBoth.ok, true);
  if (submittedBoth.ok) {
    assert.deepEqual(submittedBoth.body, {
      kind: "service",
      title: oil.title,
      intervalMonths: 12,
      intervalKm: 10_000,
      dueDate: "2027-06-15",
    });
  }

  // Unchecking unknownHistory must drop any stale custom dueDate
  const submittedUnchecked = buildServicePlanSubmission({
    title: withOdo.title,
    isEdit: false,
    period: "both",
    months: "12",
    km: "10000",
    unknownHistory: false,
    dueDate: "2027-06-15",
    carOdometerKm: 52_000,
  });
  assert.equal(submittedUnchecked.ok, true);
  if (submittedUnchecked.ok) {
    assert.deepEqual(submittedUnchecked.body, {
      kind: "service",
      title: oil.title,
      intervalMonths: 12,
      intervalKm: 10_000,
    });
  }

  // Without odometer, oil preset falls back to calendar-only and rejects mileage interval validation
  const withoutOdo = buildServicePlanPreset(oil, 0, false);
  assert.equal(withoutOdo.period, "months");
  const rejectedNoOdo = buildServicePlanSubmission({
    title: oil.title,
    isEdit: false,
    period: "both",
    months: "12",
    km: "10000",
    unknownHistory: false,
    dueDate: "",
    carOdometerKm: 0,
  });
  assert.equal(rejectedNoOdo.ok, false);

  const rejectedBadKm = buildServicePlanSubmission({
    title: oil.title,
    isEdit: false,
    period: "both",
    months: "12",
    km: "50",
    unknownHistory: false,
    dueDate: "",
    carOdometerKm: 52_000,
  });
  assert.equal(rejectedBadKm.ok, false);
});

test("resolveExpensesEmptyState and actions separate loading, error, offline, read-only, empty month, and first run", () => {
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: false,
      entryCount: 0,
      hasRecentExpenses: false,
      isError: false,
      isPaused: false,
      isOnline: true,
      canWrite: true,
      hasHistory: false,
    }),
    "loading",
  );
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: false,
      entryCount: 0,
      hasRecentExpenses: false,
      isError: true,
      isPaused: false,
      isOnline: true,
      canWrite: true,
      hasHistory: false,
    }),
    "error",
  );
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: false,
      entryCount: 0,
      hasRecentExpenses: false,
      isError: false,
      isPaused: true,
      isOnline: false,
      canWrite: true,
      hasHistory: false,
    }),
    "offline",
  );
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: true,
      entryCount: 0,
      hasRecentExpenses: false,
      isError: false,
      isPaused: false,
      isOnline: true,
      canWrite: false,
      hasHistory: true,
    }),
    "readonly",
  );
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: true,
      entryCount: 0,
      hasRecentExpenses: false,
      isError: false,
      isPaused: false,
      isOnline: true,
      canWrite: true,
      hasHistory: true,
    }),
    "empty_month",
  );
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: true,
      entryCount: 0,
      hasRecentExpenses: false,
      isError: false,
      isPaused: false,
      isOnline: true,
      canWrite: true,
      hasHistory: false,
    }),
    "first_run",
  );
  assert.equal(
    resolveExpensesEmptyState({
      hasSummary: true,
      entryCount: 2,
      hasRecentExpenses: true,
      isError: false,
      isPaused: false,
      isOnline: true,
      canWrite: true,
      hasHistory: true,
    }),
    null,
  );

  // Action permissions by role, currency, and connectivity
  assert.deepEqual(resolveExpensesEmptyActions({ role: "owner", isOnline: true, currency: "RUB" }), {
    canUseTemplates: true,
    canUseReceipt: true,
    canImportBank: true,
    canImportCsv: true,
    canUploadWorkOrder: true,
  });
  assert.deepEqual(resolveExpensesEmptyActions({ role: "owner", isOnline: true, currency: "USD" }), {
    canUseTemplates: true,
    canUseReceipt: false,
    canImportBank: false,
    canImportCsv: true,
    canUploadWorkOrder: true,
  });
  assert.deepEqual(resolveExpensesEmptyActions({ role: "owner", isOnline: false, currency: "RUB" }), {
    canUseTemplates: true,
    canUseReceipt: false,
    canImportBank: false,
    canImportCsv: false,
    canUploadWorkOrder: false,
  });
  assert.deepEqual(resolveExpensesEmptyActions({ role: "editor", isOnline: true, currency: "RUB" }), {
    canUseTemplates: true,
    canUseReceipt: true,
    canImportBank: false,
    canImportCsv: false,
    canUploadWorkOrder: false,
  });
  assert.deepEqual(resolveExpensesEmptyActions({ role: "guest", isOnline: true, currency: "RUB" }), {
    canUseTemplates: false,
    canUseReceipt: false,
    canImportBank: false,
    canImportCsv: false,
    canUploadWorkOrder: false,
  });
});

test("buildEmptyExpenseTemplates prefers saved templates and falls back to starter categories", () => {
  const fallback = buildEmptyExpenseTemplates([]);
  assert.deepEqual(
    fallback.map((item) => item.category),
    ["fuel", "wash", "parking"],
  );

  const base = { useCount: 1, lastUsedAt: null, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
  const saved: ExpenseTemplate[] = [
    { ...base, id: 1, name: "АИ-95 полный", category: "fuel", amountKopecks: 300_000, liters: 50, comment: "" },
    { ...base, id: 2, name: "Мойка у дома", category: "wash", amountKopecks: 90_000, liters: null, comment: "" },
    { ...base, id: 3, name: "Парковка", category: "parking", amountKopecks: 20_000, liters: null, comment: "" },
    { ...base, id: 4, name: "Четвёртый", category: "other", amountKopecks: 10_000, liters: null, comment: "" },
  ];
  const resolved = buildEmptyExpenseTemplates(saved);
  assert.equal(resolved.length, 3);
  assert.equal(resolved[0]?.template?.id, 1);
  assert.equal(resolved[2]?.label, "Парковка");

  assert.equal(latestOtherMonth(["2026-10", "2026-12", "2026-11"], "2026-12"), "2026-11");
  assert.equal(latestOtherMonth(["2026-12"], "2026-12"), null);
  assert.equal(latestOtherMonth(undefined, "2026-12"), null);
});
