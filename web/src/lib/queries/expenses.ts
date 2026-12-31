import { queryOptions, skipToken, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  BankBatch,
  BankItem,
  BankReconciliation,
  CsvConfirmation,
  CsvImportMode,
  CreateExpenseRequest,
  CreateExpenseTemplateRequest,
  CreateReceiptExpensesRequest,
  Expense,
  ExpenseCategory,
  ExpenseListResponse,
  ExpenseSummaryPeriod,
  MonthlySummaryResponse,
  SearchScope,
  UpdateExpenseRequest,
  UpdateExpenseTemplateRequest,
  UploadAttachmentRequest,
} from "@shared/types";
import { ApiError } from "../api.ts";
import { useCarScope } from "../car-scope.ts";
import { computePresetRanges, monthComparisonRange } from "../date-ranges.ts";
import { tripMayIncludeDate } from "../trips.ts";
import {
  attachmentQueries,
  bankQueries,
  deleteExpenseQueries,
  expenseQueries,
  invalidateCarQueries,
  isActiveUser,
  queryKeys,
  useGarageMutation,
  workQueries,
  type SummarySnapshot,
} from "./keys.ts";

function summaryPeriodFromKey(queryKey: readonly unknown[]): ExpenseSummaryPeriod | null {
  if (queryKey[4] !== "summary") return null;
  if (queryKey[5] === "year") return "year";
  if (queryKey[5] === "all") return "all";
  return typeof queryKey[5] === "string" ? "month" : null;
}

// Keep the previous month visible while the next month loads, but never leak
// another car's or account's data across a scope change.
function carScopedPlaceholder<T>(userId: number, carId: number, expectedPeriod?: ExpenseSummaryPeriod) {
  return (
    previousData: T | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ): T | undefined => {
    if (previousData === undefined || !previousQuery) return undefined;
    const [account, ownerId, entity, previousCarId] = previousQuery.queryKey;
    if (account !== "account" || ownerId !== userId || entity !== "car" || previousCarId !== carId) {
      return undefined;
    }
    if (expectedPeriod !== undefined && summaryPeriodFromKey(previousQuery.queryKey) !== expectedPeriod) {
      return undefined;
    }
    return previousData;
  };
}

export function expensesOptions({ api: carApi, key, userId, carId }: ReturnType<typeof useCarScope>, month: string) {
  return queryOptions<ExpenseListResponse>({
    queryKey: key(queryKeys.expenses(month)),
    queryFn: ({ signal }) => carApi.getExpenses(month, signal),
    staleTime: 15_000,
    placeholderData: carScopedPlaceholder<ExpenseListResponse>(userId, carId),
  });
}

export function useExpensesQuery(month: string, enabled: boolean) {
  return useQuery({ ...expensesOptions(useCarScope(), month), enabled });
}

export function useExpenseHistoryQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.expenseHistory),
    queryFn: ({ signal }) => carApi.getExpenses("", signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useExpenseQuery(id: number | null) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.expense(id)),
    queryFn: id === null ? skipToken : ({ signal }) => carApi.getExpense(id, signal),
    gcTime: 0,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
}

export function summaryOptions(
  { api: carApi, key, userId, carId }: ReturnType<typeof useCarScope>,
  month: string,
  period: ExpenseSummaryPeriod = "month",
) {
  return queryOptions<SummarySnapshot>({
    queryKey: key(queryKeys.summary(month, period)),
    queryFn: ({ signal }) => carApi.getSummary(month, period, signal),
    staleTime: 15_000,
    placeholderData: carScopedPlaceholder<SummarySnapshot>(userId, carId, period),
  });
}

export function useSummaryQuery(month: string, enabled = true, period: ExpenseSummaryPeriod = "month") {
  return useQuery({ ...summaryOptions(useCarScope(), month, period), enabled });
}

export function useMonthlyReportQuery(month: string | undefined, enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.monthlyReport(month)),
    queryFn: ({ signal }) => carApi.getMonthlyReport(month, signal),
    enabled,
    staleTime: 15_000,
  });
}

function insertExpense(items: Expense[], saved: Expense) {
  if (items.some((item) => item.id === saved.id)) return items;
  const next = items.findIndex((item) =>
    item.date < saved.date || (item.date === saved.date && item.id < saved.id),
  );
  return next < 0 ? [...items, saved] : [...items.slice(0, next), saved, ...items.slice(next)];
}

// Patch only the matching month's cached data after the server confirms the write.
// Cancel reads taken before the commit so they cannot revert the new row.
export async function cacheCreatedExpenses(
  qc: QueryClient, { key, userId }: ReturnType<typeof useCarScope>, items: Expense[],
) {
  const month = items[0]?.date.slice(0, 7);
  // All rows in the receipt form share a date. If the API ever returns a
  // mixed period, let the normal query refresh fetch each month's snapshot.
  if (!month || items.some((item) => item.date.slice(0, 7) !== month)) return;
  const listKey = key(queryKeys.expenses(month));
  const summaryKey = key(queryKeys.summary(month));
  await Promise.all([
    qc.cancelQueries({ queryKey: listKey }),
    qc.cancelQueries({ queryKey: summaryKey }),
  ]);
  if (!isActiveUser(qc, userId)) return;

  let summary = qc.getQueryData<SummarySnapshot>(summaryKey);
  if (summary?.reconciledAt) {
    summary = { ...summary, reconciledAt: undefined };
    qc.setQueryData(summaryKey, summary);
  }
  const recent = summary?.recentExpenses;
  const all = qc.getQueryData<ExpenseListResponse>(listKey)?.items ??
    (recent && recent.length === summary?.entryCount ? recent : undefined);
  if (all) qc.setQueryData(listKey, { items: items.reduce(insertExpense, all) });

  if (!summary || !recent) return;
  // A receipt is committed atomically. Seeing any of its rows means the
  // total already includes the entire batch. Older replays that do not
  // affect the five visible rows are ambiguous until the refresh.
  if (recent.some((row) => items.some((item) => item.id === row.id))) return;
  const updated = items.reduce(insertExpense, recent).slice(0, 5);
  if (!updated.some((row) => items.includes(row))) return;
  const totalKopecks = items.reduce((sum, item) => sum + item.amountKopecks,
    summary.overviewTotalKopecks ?? summary.totalKopecks);
  const oneOffDelta = items.reduce((sum, item) =>
    item.category === "service" || item.category === "other" || item.category === "insurance"
      ? sum + item.amountKopecks : sum, 0);
  const monthlyNorm = summary.monthlyNorm && oneOffDelta > 0
    ? { ...summary.monthlyNorm, oneOffKopecks: summary.monthlyNorm.oneOffKopecks + oneOffDelta }
    : summary.monthlyNorm;
  qc.setQueryData(summaryKey, {
    ...summary,
    ...(monthlyNorm ? { monthlyNorm } : {}),
    overviewTotalKopecks: Number.isSafeInteger(totalKopecks) ? totalKopecks : undefined,
    recentExpenses: updated,
  });
}

export function useCreateExpenseMutation() {
  const scope = useCarScope();
  const { api: carApi, key } = scope;
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({
      body,
      file,
      idempotencyKey,
    }: {
      body: CreateExpenseRequest;
      file?: File | null;
      idempotencyKey: string;
    }) => carApi.createExpense(body, idempotencyKey, file),
    onSuccess: async (saved, { body }) => {
      await cacheCreatedExpenses(qc, scope, [saved]);
      if (body.templateId != null) {
        void qc.invalidateQueries({ queryKey: key(queryKeys.templates) });
      }
      if (body.inboundDraftId != null) {
        void qc.invalidateQueries({ queryKey: key(queryKeys.inboundEmail) });
      }
      void invalidateCarQueries(qc, key, expenseQueries);
    },
  });
}

export function useCreateReceiptExpensesMutation() {
  const scope = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ body, idempotencyKey }: { body: CreateReceiptExpensesRequest; idempotencyKey: string }) =>
      scope.api.createReceiptExpenses(body, idempotencyKey),
    onSuccess: async ({ items }) => {
      await cacheCreatedExpenses(qc, scope, items);
      void invalidateCarQueries(qc, scope.key, expenseQueries);
    },
  });
}

export function useUpdateExpenseMutation() {
  const { api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ id, body }: { id: number; body: UpdateExpenseRequest }) =>
      carApi.updateExpense(id, body),
    onSuccess: () => {
      void invalidateCarQueries(qc, key, [...bankQueries, queryKeys.tires]);
    },
    onError: (error, { body }) => {
      if (body.fuelCompletion && error instanceof ApiError && [403, 404, 409].includes(error.status)) {
        void invalidateCarQueries(qc, key, bankQueries);
      }
    },
  });
}

export function useDeleteExpenseMutation() {
  const { api: carApi, key } = useCarScope();
  const qc = useQueryClient();

  async function tripForUndo(expense: Expense): Promise<{ tripId: number | undefined; canUndo: boolean }> {
    if (expense.tripId != null || expense.refundOfExpenseId != null) {
      return { tripId: expense.tripId, canUndo: true };
    }
    try {
      // Undo creates a new ID outside a finished trip's original ID range.
      // Capture membership before deletion, including the absence of a trip.
      const trips = await qc.fetchQuery({
        queryKey: key([...queryKeys.trips, "all"]),
        queryFn: ({ signal }) => carApi.getTrips(false, signal),
        staleTime: 5_000,
        networkMode: "always",
      });
      const candidates = trips.items.filter(trip => tripMayIncludeDate(trip, expense.date));
      const results = await Promise.allSettled(
        candidates.map(trip => qc.fetchQuery({
          queryKey: key([...queryKeys.trips, trip.id, "expenses"]),
          queryFn: ({ signal }) => carApi.getTripExpenses(trip.id, signal),
          staleTime: 5_000,
          networkMode: "always",
        })),
      );
      let hasFailure = false;
      for (let i = 0; i < candidates.length; i++) {
        const result = results[i]!;
        if (result.status === "fulfilled") {
          if (result.value.items.some(item => item.id === expense.id)) {
            return { tripId: candidates[i]!.id, canUndo: true };
          }
        } else {
          hasFailure = true;
        }
      }
      return hasFailure ? { tripId: undefined, canUndo: false } : { tripId: 0, canUndo: true };
    } catch {
      return { tripId: undefined, canUndo: false };
    }
  }

  return useMutation({
    networkMode: "always",
    mutationFn: async (target: number | Expense) => {
      const undo = typeof target === "number" || target.attachmentCount > 0
        ? { tripId: undefined, canUndo: false }
        : await tripForUndo(target);
      await carApi.deleteExpense(typeof target === "number" ? target : target.id);
      return undo;
    },
    onSuccess: () => {
      void invalidateCarQueries(qc, key, deleteExpenseQueries);
    },
  });
}

export function useAttachmentsQuery(
  target: { expenseId: number } | { serviceLogId: number } | null,
  enabled: boolean,
) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(target ? queryKeys.attachments(target) : (["attachments", "none"] as const)),
    queryFn: target ? ({ signal }) => carApi.getAttachments(target, signal) : skipToken,
    enabled: enabled && target !== null,
    staleTime: 15_000,
  });
}

export function useUploadAttachmentMutation() {
  const { api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ file, target, idempotencyKey }: UploadAttachmentRequest) =>
      carApi.uploadAttachment(file, target, idempotencyKey),
    onSuccess: () => {
      void invalidateCarQueries(qc, key, attachmentQueries);
    },
  });
}

export function useDeleteAttachmentMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    (id: number) => carApi.deleteAttachment(id),
    attachmentQueries,
  );
}

export function useSearchQuery(
  params: { q?: string; category?: ExpenseCategory; from?: string; to?: string; type?: SearchScope; limit?: number },
  enabled: boolean,
) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.search(params)),
    queryFn: ({ signal }) => carApi.search(params, signal),
    enabled,
    staleTime: 10_000,
  });
}

export function useMonthlyAnalyticsQuery(month: string, enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.monthlyAnalytics(month)),
    queryFn: ({ signal }) => carApi.monthlyAnalytics(month, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useFuelHistoryQuery(month: string) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.fuelHistory(month)),
    queryFn: ({ signal }) => carApi.fuelHistory(month, signal),
    staleTime: 15_000,
  });
}

export function useCompareAnalyticsQuery(
  params: { from: string; to: string; compareFrom?: string; compareTo?: string; category?: ExpenseCategory },
  enabled: boolean,
) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.compare(params)),
    queryFn: ({ signal }) => carApi.compareAnalytics(params, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useMonthComparison(month: string, today: string, summary?: MonthlySummaryResponse, headline = summary?.totalKopecks) {
  const ranges = summary?.entryCount ? monthComparisonRange(month, today) : null;
  const query = useCompareAnalyticsQuery(ranges ?? computePresetRanges("month_prev", month), Boolean(ranges));
  const result = query.data;
  // Future-dated entries and independently refreshed queries can change the headline.
  return ranges && result && !query.isError && !query.isPaused && summary &&
    result.previous.entryCount > 0 && result.previous.totalKopecks > 0 && result.current.totalKopecks >= 0 &&
    result.current.totalKopecks === headline && result.current.entryCount === summary.entryCount &&
    summary.trackingStartedOn && summary.trackingStartedOn <= ranges.compareTo ? result : undefined;
}

export function useBankHistoryQuery() {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(["bankImports"]),
    queryFn: ({ signal }) => carApi.bankHistory(signal),
  });
}

export type BankImportRequest = {
  items: BankItem[];
  idempotencyKey: string;
  reconciliation?: BankReconciliation;
};

export function useBankImportMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ items, idempotencyKey, reconciliation }: BankImportRequest) =>
      carApi.importBank(items, idempotencyKey, reconciliation),
    bankQueries,
  );
}

export function useUndoBankImportMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation((batch: BankBatch) => carApi.undoBank(batch.id), bankQueries);
}

export function useImportExpensesCsvMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ file, confirmation, mode }: { file: File; confirmation: CsvConfirmation; mode?: CsvImportMode }) =>
      carApi.confirmExpensesCsv(file, confirmation, mode),
    [...workQueries, ["bankImports"], queryKeys.retrofitProjects],
  );
}

export function useTemplatesQuery(enabled: boolean, refreshAtRollover = false) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.templates),
    queryFn: ({ signal }) => carApi.getTemplates(signal),
    enabled,
    staleTime: 30_000,
    refetchInterval: ({ state }) => {
      const remaining = state.data?.serverDayRemainingMs;
      if (!refreshAtRollover || remaining == null) return false;
      if (state.status === "error") return 30_000;
      return Math.max(1000, state.dataUpdatedAt + remaining - Date.now());
    },
  });
}

export function useCreateTemplateMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ body, idempotencyKey }: { body: CreateExpenseTemplateRequest; idempotencyKey: string }) =>
      carApi.createTemplate(body, idempotencyKey),
    [queryKeys.templates],
  );
}

export function useUpdateTemplateMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body }: { id: number; body: UpdateExpenseTemplateRequest }) =>
      carApi.updateTemplate(id, body),
    [queryKeys.templates],
  );
}

export function useConfirmRecurringTemplateMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, dueDate, idempotencyKey, existingExpenseId }: { id: number; dueDate: string; idempotencyKey: string; existingExpenseId?: number }) =>
      carApi.confirmRecurringTemplate(id, { dueDate, existingExpenseId }, idempotencyKey),
    [queryKeys.templates, ...expenseQueries],
  );
}

export function useSkipRecurringTemplateMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, dueDate }: { id: number; dueDate: string }) => carApi.skipRecurringTemplate(id, { dueDate }),
    [queryKeys.templates],
  );
}

export function useDeleteTemplateMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    (id: number) => carApi.deleteTemplate(id),
    [queryKeys.templates],
  );
}
