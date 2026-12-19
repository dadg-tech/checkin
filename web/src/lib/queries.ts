import { queryOptions, skipToken, useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type {
  ParkingStateResponse,
  RecordParkingExpenseRequest,
  StartParkingRequest,
  UpdateParkingRequest,
  BankBatch,
  BankItem,
  BankReconciliation,
  CarCheatSheet,
  CarResponse,
  CarsResponse,
  CsvConfirmation,
  CsvImportMode,
  CompleteMaintenanceRequest,
  CommitWorkOrderRequest,
  CreateExpenseRequest,
  CreateExpenseTemplateRequest,
  CreateInspectionRequest,
  CreateIssueRequest,
  CreateMaintenanceItemRequest,
  CreateOdometerRequest,
  CreateReceiptExpensesRequest,
  CreateServiceLogRequest,
  CreateSupplyRequest,
  CreateSymptomRequest,
  Expense,
  ExpenseCategory,
  ExpenseListResponse,
  ExpenseSummaryPeriod,
  FinishTripRequest,
  GarageCohortMode,
  GarageRoleFilter,
  InspectionTemplateInput,
  InsurancePolicy,
  InsurancePolicyInput,
  IssueStatus,
  MarketSelection,
  MonthlySummaryResponse,
  OnboardingRequest,
  PilotBoard,
  PilotDraft,
  PilotRequest,
  PostponeMaintenanceRequest,
  ResolveIssueRequest,
  SaveCarPassportRequest,
  SearchScope,
  SessionResponse,
  StartTripRequest,
  StudioLight,
  TireChangeoverInput,
  TireSeason,
  TireSetDetails,
  Trip,
  WarrantyInput,
  UpdateCarRequest,
  UpdateExpenseRequest,
  UpdateExpenseTemplateRequest,
  UpdateIssueRequest,
  UpdateMaintenanceItemRequest,
  UploadAttachmentRequest,
  VoiceStatusResponse,
  WorkshopInput,
} from "@shared/types";
import { api, ApiError, createCarApi } from "./api.ts";
import { carKey, carsKey, useCarScope } from "./car-scope.ts";
import { loadOfflineCheatSheet, saveOfflineCheatSheet, type CheatSheetContext } from "./cheat-sheet-cache.ts";
import { clearOfflineEnvelope } from "./offline-envelope.ts";
import { deleteOfflineQueueDatabase } from "./offline-queue.ts";

const analyticsKey = ["analytics"] as const;

export const queryKeys = {
  session: ["session"] as const,
  admin: (userId: number) => ["account", userId, "admin"] as const,
  family: (userId: number) => ["account", userId, "family"] as const,
  garageOverview: (userId: number, month: string, role: GarageRoleFilter, cohort: GarageCohortMode) =>
    ["account", userId, "garageOverview", month, role, cohort] as const,
  car: ["car"] as const,
  carPassport: ["carPassport"] as const,
  cheatSheet: ["cheatSheet"] as const,
  voiceStatus: ["voiceStatus"] as const,
  market: ["market"] as const,
  marketModels: ["marketModels"] as const,
  odometer: ["odometer"] as const,
  trips: ["trips"] as const,
  parking: ["parking"] as const,
  history: ["history"] as const,
  tires: ["tires"] as const,
  warranties: ["warranties"] as const,
  workshops: ["workshops"] as const,
  retrofitProjects: ["retrofitProjects"] as const,
  expenses: (month?: string) => (month ? (["expenses", month] as const) : (["expenses"] as const)),
  expenseHistory: ["expenses", "history"] as const,
  expense: (id: number | null) => ["expenses", "detail", id] as const,
  summary: (month: string, period: ExpenseSummaryPeriod = "month") => {
    switch (period) {
      case "month": return ["summary", month] as const;
      case "year": return ["summary", "year", month.slice(0, 4)] as const;
      case "all": return ["summary", "all"] as const;
    }
  },
  maintenance: ["maintenance"] as const,
  supplies: ["supplies"] as const,
  pilot: ["pilot"] as const,
  issues: ["issues"] as const,
  inspectionTemplates: ["inspectionTemplates"] as const,
  inspections: ["inspections"] as const,
  symptoms: ["symptoms"] as const,
  serviceLogs: ["serviceLogs"] as const,
  serviceMap: ["serviceLogs", "map"] as const,
  parts: ["parts"] as const,
  partsPlan: ["parts-plan"] as const,
  serviceBook: ["serviceBook"] as const,
  stoLink: ["stoLink"] as const,
  reminders: ["reminders"] as const,
  attachments: (target: { expenseId: number } | { serviceLogId: number }) =>
    "expenseId" in target
      ? (["attachments", "expense", target.expenseId] as const)
      : (["attachments", "serviceLog", target.serviceLogId] as const),
  search: (params: { q?: string; category?: ExpenseCategory; from?: string; to?: string; type?: SearchScope }) =>
    ["search", params.q ?? "", params.category ?? "", params.from ?? "", params.to ?? "", params.type ?? "all"] as const,
  analytics: analyticsKey,
  monthlyAnalytics: (month: string) => [...analyticsKey, "monthly", month] as const,
  fuelHistory: (month: string) => [...analyticsKey, "fuel", month] as const,
  compare: (params: { from: string; to: string; compareFrom?: string; compareTo?: string; category?: ExpenseCategory }) =>
    [...analyticsKey, "compare", params.from, params.to, params.compareFrom ?? "", params.compareTo ?? "", params.category ?? ""] as const,
  templates: ["templates"] as const,
};

function isActiveUser(qc: QueryClient, userId: number | undefined): boolean {
  return qc.getQueryData<SessionResponse>(queryKeys.session)?.user?.id === userId;
}

function clearAccountQueries(qc: QueryClient) {
  qc.removeQueries({ queryKey: ["account"] });
}

function prepareSession(qc: QueryClient, { cars, ...session }: SessionResponse): SessionResponse {
  if (!isActiveUser(qc, session.user?.id)) {
    clearAccountQueries(qc);
  }
  if (session.authenticated && session.user && cars) {
    const key = carsKey(session.user.id);
    const cached = qc.getQueryData<CarsResponse>(key);
    if (!cached) {
      qc.setQueryData<CarsResponse>(key, { cars });
    } else {
      // Refresh permissions immediately without replacing newer garage edits.
      const permissions = new Map(cars.map(car => [car.id, car.writesAllowed]));
      const updated = cached.cars.map(car => {
        const allowed = permissions.get(car.id);
        return allowed === undefined || allowed === car.writesAllowed ? car : { ...car, writesAllowed: allowed };
      });
      if (updated.some((car, index) => car !== cached.cars[index])) qc.setQueryData<CarsResponse>(key, { cars: updated });
    }
  }
  return session;
}

async function installSession(qc: QueryClient, session: SessionResponse) {
  await qc.cancelQueries({ queryKey: queryKeys.session });
  qc.setQueryData(queryKeys.session, prepareSession(qc, session));
}

export async function applyAccessRefresh(qc: QueryClient, userId: number, session: SessionResponse) {
  if (session.user?.id !== userId || !isActiveUser(qc, userId)) return false;
  // A slower session request started when returning from Telegram could undo a successful recheck.
  await qc.cancelQueries({ queryKey: queryKeys.session });
  if (!isActiveUser(qc, userId)) return false;
  qc.setQueryData(queryKeys.session, prepareSession(qc, session));
  void qc.invalidateQueries({ queryKey: carsKey(userId) });
  return true;
}

export function sessionOptions(qc: QueryClient) {
  return queryOptions({
    queryKey: queryKeys.session,
    queryFn: async ({ signal }) => {
      const session = await api.getSession(signal);
      return signal.aborted ? session : prepareSession(qc, session);
    },
    staleTime: 60_000,
    refetchOnWindowFocus: "always",
    retryOnMount: false,
    retry: false,
    networkMode: "always",
  });
}

export function useSessionQuery() {
  return useQuery(sessionOptions(useQueryClient()));
}

export function carOptions({ api: carApi, key }: ReturnType<typeof useCarScope>) {
  return queryOptions({
    queryKey: key(queryKeys.car),
    queryFn: ({ signal }) => carApi.getCar(signal),
    staleTime: 30_000,
  });
}

export function useCarQuery() {
  return useQuery(carOptions(useCarScope()));
}

export function useCarPassportQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.carPassport),
    queryFn: ({ signal }) => carApi.getCarPassport(signal),
    enabled,
    staleTime: 30_000,
    networkMode: "always",
  });
}

export function useCarCheatSheetQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.cheatSheet),
    queryFn: ({ signal }) => carApi.getCarCheatSheet(signal),
    enabled,
    staleTime: 30_000,
    networkMode: "always",
    retry: false,
  });
}

export function useAssistantStatusQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(["assistantStatus"]),
    queryFn: ({ signal }) => carApi.getAssistant(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useVoiceStatusQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery<VoiceStatusResponse>({
    queryKey: key(queryKeys.voiceStatus),
    queryFn: ({ signal }) => carApi.voiceStatus(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useMarketQuery() {
  const { api: carApi, key, currency } = useCarScope();
  return useQuery({
    enabled: currency === "RUB",
    queryKey: key(queryKeys.market),
    queryFn: ({ signal }) => carApi.getMarket(signal),
    staleTime: 60_000,
    retry: false,
  });
}

export function useMarketModelsQuery() {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.marketModels),
    queryFn: ({ signal }) => carApi.getMarketModels(signal),
    staleTime: 3_600_000,
    retry: false,
  });
}

export function useSetMarketMutation() {
  const { api: carApi, key, userId } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (selection: MarketSelection | null) => carApi.setMarket(selection),
    onSuccess: async (response) => {
      const queryKey = key(queryKeys.market);
      await qc.cancelQueries({ queryKey });
      if (isActiveUser(qc, userId)) {
        qc.setQueryData(queryKey, response);
      }
    },
  });
}

export function useOdometerQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.odometer),
    queryFn: ({ signal }) => carApi.getOdometer(signal),
    enabled,
    staleTime: 30_000,
  });
}

export function useParkingQuery(carId: number) {
  const scope = useCarScope();
  return useQuery({
    queryKey: [...carKey(scope.userId, carId), ...queryKeys.parking],
    queryFn: ({ signal }) => createCarApi(carId).getActiveParking(signal),
    retry: false,
  });
}

type ParkingWrite =
  | { kind: "start"; body: StartParkingRequest; file?: File | null }
  | { kind: "update"; id: number; body: UpdateParkingRequest }
  | { kind: "photo"; id: number; file: File }
  | { kind: "expense"; id: number; body: RecordParkingExpenseRequest; key: string }
  | { kind: "finish"; id: number };

export function useParkingMutation() {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = key(queryKeys.parking);
  return useMutation({
    networkMode: "always",
    mutationFn: async (input: ParkingWrite) => {
      switch (input.kind) {
        case "start": return api.startParking(input.body, input.file);
        case "update": return api.updateParking(input.id, input.body);
        case "photo": return api.uploadParkingPhoto(input.id, input.file);
        case "expense": return (await api.recordParkingExpense(input.id, input.body, input.key)).session;
        case "finish": return api.finishParking(input.id);
      }
    },
    onSuccess: async (session, input) => {
      await qc.cancelQueries({ queryKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData<ParkingStateResponse>(queryKey, previous => {
        if (!session.endedAt) return { active: session };
        if (previous?.active?.id === session.id) return { active: null };
        return previous;
      });
      if (input.kind === "expense") {
        void invalidateCarQueries(qc, key, [...expenseQueries, queryKeys.parking]);
        return;
      }
      void qc.invalidateQueries({ queryKey });
    },
    onError: (error, input) => {
      if (input.kind === "start" || input.kind === "update" || input.kind === "finish" ||
        error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 409)) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useTripsQuery(activeOnly: boolean) {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  return useQuery({
    queryKey: key([...queryKeys.trips, activeOnly ? "active" : "all"]),
    queryFn: async ({ signal }) => {
      const list = await api.getTrips(activeOnly, signal);
      // The garage stays mounted behind the sheet. Reflect changes by other drivers there too.
      if (!activeOnly && !signal.aborted && isActiveUser(qc, userId)) {
        qc.setQueryData(key([...queryKeys.trips, "active"]), { items: list.items.filter((trip) => !trip.endDate) });
        const latest = list.items[0];
        const car = qc.getQueryData<CarResponse>(key(queryKeys.car));
        if (latest && car && latest.startOdometerKm + latest.distanceKm > car.odometerKm) {
          void invalidateCarQueries(qc, key, odometerQueries);
        }
      }
      return list;
    },
    retry: false,
  });
}

export function useTripExpensesQuery(id: number) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key([...queryKeys.trips, id, "expenses"]),
    queryFn: ({ signal }) => api.getTripExpenses(id, signal),
  });
}

export function useSaveTripMutation() {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  const trips = key(queryKeys.trips);
  return useMutation({
    networkMode: "always",
    mutationFn: (input:
      | { idempotencyKey: string; body: StartTripRequest }
      | { id: number; body: FinishTripRequest },
    ) => "id" in input ? api.finishTrip(input.id, input.body) : api.startTrip(input.body, input.idempotencyKey),
    onSuccess: async (trip) => {
      await qc.cancelQueries({ queryKey: trips });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData<{ items: Trip[] }>([...trips, "all"], (list) => list && ({
        items: [trip, ...list.items.filter((item) => item.id !== trip.id)],
      }));
      qc.setQueryData([...trips, "active"], { items: trip.endDate ? [] : [trip] });
      void invalidateCarQueries(qc, key, [queryKeys.trips, ...odometerQueries]);
    },
    onError: (error) => {
      // Another driver may have started or finished this trip in the meantime.
      const conflict = error instanceof ApiError && error.status === 409;
      void qc.invalidateQueries({ queryKey: conflict ? trips : [...trips, "active"] });
    },
  });
}

export function useCarHistoryQuery(year: string) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key([...queryKeys.history, year]),
    queryFn: ({ signal }) => api.getHistory(year, signal),
  });
}

export function useTiresQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.tires),
    queryFn: ({ signal }) => carApi.getTires(signal),
    enabled,
    staleTime: 30_000,
  });
}

export function useSaveTiresMutation() {
  const { api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input:
      | { season: TireSeason; details: TireSetDetails }
      | { changeover: TireChangeoverInput; id?: number },
    ) => "details" in input
      ? carApi.updateTireSet(input.season, input.details)
      : carApi.saveTireChangeover(input.changeover, input.id),
    onSuccess: () => invalidateCarQueries(qc, key, [queryKeys.tires, queryKeys.history, queryKeys.serviceMap, ["summary"]]),
  });
}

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

// Only the overview and journal can immediately reflect a confirmed write.
// Derived analytics (category shares, ownership costs) stay on one snapshot.
export type SummarySnapshot = MonthlySummaryResponse & { overviewTotalKopecks?: number };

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

export function useMiniAppLoginMutation(transfer = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (initData: string) => api.miniAppLogin(initData, transfer),
    onSuccess: (session) => installSession(qc, session),
    onError: (error) => {
      const session = qc.getQueryData<SessionResponse>(queryKeys.session);
      if (session && error instanceof ApiError && (error.code === "closed_beta" || error.code === "access_required")) {
        // A denied signed login clears the previous account.
        return installSession(qc, {
          authenticated: false, isAdmin: false, user: null, authModes: session.authModes,
        });
      }
    },
  });
}

export function useDevLoginMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.devLogin(),
    onSuccess: (session) => installSession(qc, session),
  });
}

export function useUpdateNotificationsMutation(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.updateNotifications,
    networkMode: "always",
    onSuccess: (notifications, { cityCode }) => {
      qc.setQueryData<SessionResponse>(queryKeys.session, (session) => {
        if (session?.user?.id !== userId) return;
        return {
          ...session,
          user: {
            ...session.user,
            notifications,
            ...(cityCode === undefined ? {} : { cityCode, suggestedCityCode: undefined }),
          },
        };
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useMarkInterfaceTourMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => api.markInterfaceTourSeen({ version }),
    networkMode: "always",
    onMutate: async (version) => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      const previous = qc.getQueryData<SessionResponse>(queryKeys.session);
      qc.setQueryData<SessionResponse>(queryKeys.session, (session) => {
        if (!session?.user) return session;
        return { ...session, user: { ...session.user, interfaceTourVersion: version } };
      });
      return { previous };
    },
    onError: (_error, _version, context) => {
      if (context?.previous && isActiveUser(qc, context.previous.user?.id)) {
        qc.setQueryData(queryKeys.session, context.previous);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useLogoutMutation(onLoggedOut: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (scope: "all" | void) => api.logout(scope === "all"),
    onSuccess: async () => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      onLoggedOut();
      clearAccountQueries(qc);
      clearOfflineEnvelope();
      void deleteOfflineQueueDatabase();
      qc.setQueryData<SessionResponse>(queryKeys.session, (previous) =>
        previous && { ...previous, authenticated: false, isAdmin: false, user: null },
      );
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

const odometerQueries = [queryKeys.history, queryKeys.car, queryKeys.odometer, queryKeys.warranties, queryKeys.maintenance, ["summary"]];

const expenseQueries = [
  ...odometerQueries, queryKeys.serviceMap, queryKeys.retrofitProjects, queryKeys.expenses(), queryKeys.trips, ["search"], queryKeys.analytics,
];
const deleteExpenseQueries = [...expenseQueries, queryKeys.serviceLogs, queryKeys.supplies, queryKeys.tires, queryKeys.serviceBook, ["estimates"], queryKeys.parts, ["workOrders"]];

function invalidateCarQueries(qc: QueryClient, key: (suffix: QueryKey) => QueryKey, queries: readonly QueryKey[]) {
  return Promise.all(queries.map((suffix) => qc.invalidateQueries({ queryKey: key(suffix) })));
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
  return useMutation({
    networkMode: "always",
    mutationFn: (id: number) => carApi.deleteExpense(id),
    onSuccess: () => {
      void invalidateCarQueries(qc, key, deleteExpenseQueries);
    },
  });
}

export function useOnboardingMutation(carId: number) {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: OnboardingRequest) => carApi.finishOnboarding(body),
    networkMode: "always",
    onSuccess: (_, body) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData<CarsResponse>(carsKey(userId), (data) =>
        data && { cars: data.cars.map((car) => car.id === carId
          ? { ...car, onboardingPending: false, ...("skip" in body ? {} : { name: body.name, currency: body.currency ?? car.currency }) }
          : car) },
      );
      void qc.invalidateQueries({ queryKey: carsKey(userId) });
      if (!("skip" in body)) void qc.invalidateQueries({ queryKey: key([]) });
    },
  });
}

export function useBmwCatalogQuery(enabled: boolean) {
  return useQuery({
    queryKey: ["bmw-catalog"],
    queryFn: () => import("./bmw-catalog.ts"),
    enabled,
    staleTime: Infinity,
    networkMode: "always",
    retry: false,
  });
}

export function useBmwCoversQuery(enabled: boolean) {
  return useQuery({
    queryKey: ["bmw-covers"],
    enabled,
    staleTime: 60 * 60 * 1000,
    queryFn: ({ signal }) => api.getBmwCovers(signal),
  });
}

export function useUpdateCarMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (body: UpdateCarRequest) => carApi.updateCar(body),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
      void qc.invalidateQueries({ queryKey: carsKey(userId) });
    },
  });
}

export function useSaveCarPassportMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveCarPassportRequest) => carApi.saveCarPassport(body),
    networkMode: "always",
    onSuccess: async (passport, { profile }) => {
      if (!isActiveUser(qc, userId)) return;
      const passportKey = key(queryKeys.carPassport);
      await qc.cancelQueries({ queryKey: passportKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(passportKey, passport);
      if (profile) void qc.invalidateQueries({ queryKey: carsKey(userId) });
      await qc.invalidateQueries({ queryKey: key(queryKeys.car) });
    },
  });
}

export type SaveCarCheatSheetVariables = CarCheatSheet | { sheet: CarCheatSheet; context?: CheatSheetContext };

export function useSaveCarCheatSheetMutation() {
  const { userId, carId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveCarCheatSheetVariables) =>
      carApi.saveCarCheatSheet("sheet" in input ? input.sheet : input),
    networkMode: "always",
    onSuccess: async (saved, input) => {
      if (!isActiveUser(qc, userId)) return;
      const cheatKey = key(queryKeys.cheatSheet);
      await qc.cancelQueries({ queryKey: cheatKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(cheatKey, saved);
      const context = ("sheet" in input ? input.context : undefined) ??
        loadOfflineCheatSheet(userId, carId)?.context;
      if (context) saveOfflineCheatSheet({ userId, carId, sheet: saved, context });
      void qc.invalidateQueries({ queryKey: cheatKey });
      void qc.invalidateQueries({ queryKey: key(queryKeys.car) });
    },
  });
}

function useInsurancePolicyMutation<TVariables>(mutationFn: (variables: TVariables) => Promise<InsurancePolicy>) {
  const { userId, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    networkMode: "always",
    onSuccess: async (policy) => {
      if (!isActiveUser(qc, userId)) return;
      const passportKey = key(queryKeys.carPassport);
      await qc.cancelQueries({ queryKey: passportKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(passportKey, (current: { insurancePolicies?: InsurancePolicy[] } | undefined) => {
        if (!current) return current;
        const existing = current.insurancePolicies ?? [];
        const found = existing.some((item) => item.id === policy.id);
        return {
          ...current,
          insurancePolicies: found
            ? existing.map((item) => (item.id === policy.id ? policy : item))
            : [...existing, policy],
        };
      });
      await qc.invalidateQueries({ queryKey: passportKey });
    },
  });
}

export function useCreateInsurancePolicyMutation() {
  const { api } = useCarScope();
  return useInsurancePolicyMutation((body: InsurancePolicyInput) => api.createInsurancePolicy(body));
}

export function useUpdateInsurancePolicyMutation() {
  const { api } = useCarScope();
  return useInsurancePolicyMutation(({ id, body }: { id: number; body: InsurancePolicyInput }) => api.updateInsurancePolicy(id, body));
}

export function useUploadCarPhotoMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (file: File) => carApi.uploadCarPhoto(file),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
    },
  });
}

export function useDeleteCarPhotoMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: () => carApi.deleteCarPhoto(),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
    },
  });
}

export function useStudioCoverStatusQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(["studio-cover-status"]),
    queryFn: ({ signal }) => carApi.getStudioCoverStatus(signal),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useGenerateStudioCoverPreviewMutation() {
  const { api: carApi } = useCarScope();
  return useMutation({
    networkMode: "always",
    mutationFn: (file?: File) => carApi.generateStudioCoverPreview(file),
  });
}

export function useApplyStudioCoverMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ previewId, studioLights }: { previewId: string; studioLights?: StudioLight[] }) =>
      carApi.applyStudioCover(previewId, studioLights),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
    },
  });
}

export function useCreateOdometerMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: CreateOdometerRequest; idempotencyKey?: string }) =>
      carApi.createOdometer(body, idempotencyKey),
    networkMode: "always",
    onSuccess: (result) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), result.car);
      void qc.invalidateQueries({ queryKey: key(queryKeys.trips) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.history) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.odometer) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.warranties) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.maintenance) });
      void qc.invalidateQueries({ queryKey: key(["summary"]) });
    },
  });
}

export function useMaintenanceQuery() {
  const { api: carApi, key } = useCarScope();
  return useQuery({ queryKey: key(queryKeys.maintenance), queryFn: ({ signal }) => carApi.getMaintenance(signal) });
}

export function usePilotQuery(enabled: boolean) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.pilot),
    queryFn: ({ signal }) => api.getPilot(signal),
    enabled,
    retry: false,
    refetchInterval: ({ state }) => state.data?.requests.some((r) => r.state === "open" || r.state === "booked")
      ? 15_000 : false,
  });
}

export function usePilotActions() {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = key(queryKeys.pilot);

  async function update(request: PilotRequest) {
    await qc.cancelQueries({ queryKey });
    if (!isActiveUser(qc, userId)) return;
    qc.setQueryData<PilotBoard>(queryKey, (board) => board && ({
      ...board, requests: [request, ...board.requests.filter((row) => row.id !== request.id)],
    }));
    if (request.state === "confirmed") void invalidateCarQueries(qc, key, [...workQueries, queryKeys.serviceMap]);
  }

  function refresh() {
    void qc.invalidateQueries({ queryKey });
  }

  const create = useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: PilotDraft; idempotencyKey: string }) => api.createPilot(body, idempotencyKey),
    networkMode: "always",
    onSuccess: update,
    onSettled: refresh,
  });
  const action = useMutation({
    mutationFn: (args: Parameters<typeof api.pilotAction>) => api.pilotAction(...args),
    networkMode: "always",
    onSuccess: update,
    onError: (_error, [, command]) => {
      if (command === "confirm") void invalidateCarQueries(qc, key, [queryKeys.serviceMap, queryKeys.supplies]);
    },
    onSettled: refresh,
  });
  return { create, action, refresh };
}

export function useSuppliesQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.supplies),
    queryFn: ({ signal }) => carApi.getSupplies(signal),
    enabled,
  });
}

export function useCreateSupplyMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ body, idempotencyKey }: { body: CreateSupplyRequest; idempotencyKey: string }) =>
      carApi.createSupply(body, idempotencyKey),
    [queryKeys.supplies, queryKeys.history, queryKeys.expenses(), queryKeys.trips, ["summary"], queryKeys.analytics, ["search"]],
  );
}

export function useIssuesQuery(status: IssueStatus | "all" = "all", enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key([...queryKeys.issues, status]),
    queryFn: ({ signal }) => carApi.getIssues(status, signal),
    enabled,
  });
}

export function useInspectionTemplatesQuery() {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.inspectionTemplates),
    queryFn: ({ signal }) => api.getInspectionTemplates(signal),
    networkMode: "always",
  });
}

export function useInspectionsQuery() {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.inspections),
    queryFn: ({ signal }) => api.getInspections(signal),
    networkMode: "always",
  });
}

export function useSymptomsQuery() {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.symptoms),
    queryFn: ({ signal }) => api.getSymptoms(signal),
    networkMode: "always",
    gcTime: 0,
  });
}

export function useServiceLogsQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.serviceLogs),
    queryFn: ({ signal }) => carApi.getServiceLogs(signal),
    notifyOnChangeProps: ["data", "error"],
    enabled,
  });
}

export function useBmwClubQuery(enabled: boolean) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(["bmw-club"]),
    queryFn: ({ signal }) => api.getClub(signal),
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    networkMode: "always",
  });
}

export function useEstimatesQuery() {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(["estimates"]),
    queryFn: ({ signal }) => api.getEstimates(signal),
    networkMode: "always",
    gcTime: 0,
  });
}

export function useWorkOrderQuery(expenseId: number | undefined) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(["workOrders", expenseId]),
    queryFn: expenseId ? async ({ signal }) => {
      try {
        return await api.getWorkOrder(expenseId, signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    } : skipToken,
    networkMode: "always",
    gcTime: 0,
  });
}

export function useCommitWorkOrderMutation() {
  const { api } = useCarScope();
  return useGarageMutation(
    ({ body, idempotencyKey }: { body: CommitWorkOrderRequest; idempotencyKey: string }) =>
      api.commitWorkOrder(body, idempotencyKey),
    [...workQueries, queryKeys.serviceMap, ["estimates"], ["workOrders"], ["bmw-club"]],
  );
}

export function usePartsPlanQuery(enabled: boolean) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.partsPlan), enabled, gcTime: 0, networkMode: "always",
    queryFn: ({ signal }) => api.getPartsPlan(signal),
  });
}

export function usePartsQuery() {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.parts),
    queryFn: ({ signal }) => api.getParts(signal),
    gcTime: 0,
    networkMode: "always",
  });
}

export function useServiceMapQuery(enabled = true) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.serviceMap),
    queryFn: ({ signal }) => api.getServiceMap(signal),
    gcTime: 0,
    networkMode: "always",
    enabled,
  });
}

export function useSetZonesMutation() {
  const { api } = useCarScope();
  return useGarageMutation(api.setZones, [queryKeys.serviceMap, queryKeys.maintenance]);
}

export function useCreateRepairMutation() {
  const { api } = useCarScope();
  return useGarageMutation(
    ({ body, idempotencyKey }: { body: CreateServiceLogRequest; idempotencyKey: string }) =>
      api.createServiceLog(body, idempotencyKey),
    workQueries,
  );
}

export function useServiceBookQuery() {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.serviceBook),
    queryFn: ({ signal }) => carApi.getServiceBook(signal),
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
    networkMode: "always",
  });
}

export function useRemindersQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.reminders),
    queryFn: ({ signal }) => carApi.getReminders(signal),
    notifyOnChangeProps: ["data", "error"],
    enabled,
  });
}

const workQueries = [
  queryKeys.history,
  queryKeys.parts,
  queryKeys.serviceBook,
  queryKeys.warranties,
  queryKeys.maintenance,
  queryKeys.supplies,
  ["search"],
  queryKeys.issues,
  queryKeys.serviceLogs,
  queryKeys.expenses(),
  ["summary"],
  queryKeys.analytics,
  queryKeys.car,
  queryKeys.odometer,
  queryKeys.trips,
  queryKeys.reminders,
];

const maintenanceQueries = [queryKeys.maintenance, queryKeys.reminders, ["summary"]];
const attachmentQueries = [["attachments"], queryKeys.history, queryKeys.serviceBook, queryKeys.warranties, queryKeys.expenses(), ["summary"], queryKeys.serviceLogs, ["search"]];

function useGarageMutation<Result, Variables>(
  mutationFn: (variables: Variables) => Promise<Result>,
  affectedQueries: readonly QueryKey[],
) {
  const { key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    networkMode: "always",
    onSuccess: () => invalidateCarQueries(qc, key, affectedQueries),
  });
}

export function useWorkshopsQuery() {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.workshops),
    queryFn: ({ signal }) => carApi.getWorkshops(signal),
    staleTime: 0,
  });
}

export function useCreateWorkshopMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(carApi.createWorkshop, [queryKeys.workshops]);
}

export function useUpdateWorkshopMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body }: { id: number; body: Partial<WorkshopInput> }) => carApi.updateWorkshop(id, body),
    [queryKeys.workshops],
  );
}

export function useDeleteWorkshopMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(carApi.deleteWorkshop, [queryKeys.workshops]);
}

export function useCreateMaintenanceItemMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    (body: CreateMaintenanceItemRequest) => carApi.createMaintenanceItem(body),
    [...maintenanceQueries, queryKeys.serviceMap],
  );
}

export function useUpdateMaintenanceItemMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body }: { id: number; body: UpdateMaintenanceItemRequest }) => carApi.updateMaintenanceItem(id, body),
    maintenanceQueries,
  );
}

export function useDeleteMaintenanceItemMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(carApi.deleteMaintenanceItem, [
    queryKeys.maintenance, queryKeys.history, queryKeys.issues, queryKeys.serviceLogs, queryKeys.reminders, ["summary"],
  ]);
}

export function useCompleteMaintenanceItemMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body, idempotencyKey, file }: { id: number; body: CompleteMaintenanceRequest; idempotencyKey: string; file: File | null }) =>
      carApi.completeMaintenanceItem(id, body, idempotencyKey, file),
    workQueries,
  );
}

export function usePostponeMaintenanceItemMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body }: { id: number; body: PostponeMaintenanceRequest }) => carApi.postponeMaintenanceItem(id, body),
    maintenanceQueries,
  );
}

export function useCreateIssueMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation((body: CreateIssueRequest) => carApi.createIssue(body), [queryKeys.issues, queryKeys.history, queryKeys.serviceMap, queryKeys.maintenance]);
}

export function useSaveInspectionTemplateMutation() {
  const { api } = useCarScope();
  return useGarageMutation(
    ({ body, idempotencyKey, id }: { body: InspectionTemplateInput; idempotencyKey: string; id?: number }) =>
      api.saveInspectionTemplate(body, idempotencyKey, id),
    [queryKeys.inspectionTemplates],
  );
}

export function useDeleteInspectionTemplateMutation() {
  const { api } = useCarScope();
  return useGarageMutation(api.deleteInspectionTemplate, [queryKeys.inspectionTemplates]);
}

export function useCreateInspectionMutation() {
  const { api, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ body, idempotencyKey }: { body: CreateInspectionRequest; idempotencyKey: string }) =>
      api.createInspection(body, idempotencyKey),
    onSuccess: () => invalidateCarQueries(qc, key, [queryKeys.inspections, queryKeys.issues, queryKeys.history]),
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
        void qc.invalidateQueries({ queryKey: key(queryKeys.inspectionTemplates) });
      }
    },
  });
}

export function useCreateSymptomMutation() {
  const { api, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ body, idempotencyKey }: { body: CreateSymptomRequest; idempotencyKey: string }) =>
      api.createSymptom(body, idempotencyKey),
    // The server may have stored the recording even if the response was lost.
    onSettled: () => invalidateCarQueries(qc, key, [queryKeys.symptoms, queryKeys.serviceMap, queryKeys.maintenance]),
  });
}

export function useDeleteSymptomMutation() {
  const { api } = useCarScope();
  return useGarageMutation(api.deleteSymptom, [queryKeys.symptoms, queryKeys.serviceMap, queryKeys.maintenance]);
}

export function useUpdateIssueMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body }: { id: number; body: UpdateIssueRequest }) => carApi.updateIssue(id, body),
    [queryKeys.issues, queryKeys.history, queryKeys.serviceMap, queryKeys.maintenance],
  );
}

export function useDeleteIssueMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(carApi.deleteIssue, [queryKeys.issues, queryKeys.history, queryKeys.serviceLogs, queryKeys.serviceMap, queryKeys.maintenance]);
}

export function useResolveIssueMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body, idempotencyKey }: { id: number; body: ResolveIssueRequest; idempotencyKey: string }) =>
      carApi.resolveIssue(id, body, idempotencyKey),
    workQueries,
  );
}

export function useDeleteServiceLogMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(carApi.deleteServiceLog, workQueries);
}

export function useWarrantiesQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.warranties),
    queryFn: ({ signal }) => carApi.getWarranties(signal),
    enabled,
  });
}

export function useSaveWarrantyMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(
    ({ id, body }: { id: string; body: WarrantyInput }) => carApi.saveWarranty(id, body),
    [queryKeys.warranties],
  );
}

export function useDeleteWarrantyMutation() {
  const { api: carApi } = useCarScope();
  return useGarageMutation(carApi.deleteWarranty, [queryKeys.warranties]);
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
  params: { q?: string; category?: ExpenseCategory; from?: string; to?: string; type?: SearchScope },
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

const bankQueries = [...expenseQueries, ["bankImports"]];

// A chat action can change a fresh cache while the Mini App is minimized.
// Mark hidden tabs stale as well, and reuse any focus refetch already in flight.
export function refreshJournal(qc: QueryClient, key: (suffix: QueryKey) => QueryKey) {
  for (const suffix of bankQueries) {
    void qc.invalidateQueries({ queryKey: key(suffix) }, { cancelRefetch: false });
  }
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

export function useTemplatesQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.templates),
    queryFn: ({ signal }) => carApi.getTemplates(signal),
    enabled,
    staleTime: 30_000,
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
    ({ id, dueDate, idempotencyKey }: { id: number; dueDate: string; idempotencyKey: string }) =>
      carApi.confirmRecurringTemplate(id, { dueDate }, idempotencyKey),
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

export function useCarsQuery(userId: number, enabled = true) {
  return useQuery({
    queryKey: carsKey(userId),
    queryFn: ({ signal }) => api.getCars(signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useGarageOverviewQuery(
  userId: number,
  params: { month: string; role: GarageRoleFilter; cohort: GarageCohortMode },
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.garageOverview(userId, params.month, params.role, params.cohort),
    queryFn: ({ signal }) => api.getGarageOverview(params, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useCreateCarMutation(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.createCar,
    networkMode: "always",
    onSuccess: ({ car }) => {
      qc.setQueryData<CarsResponse>(carsKey(userId), (data) =>
        data && { cars: [...data.cars.filter((option) => option.id !== car.id), car] },
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
      return qc.invalidateQueries({ queryKey: carsKey(userId) });
    },
  });
}

export function useSetCarArchivedMutation(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ carId, archive }: { carId: number; archive: boolean }) => api.setCarArchived(carId, archive),
    networkMode: "always",
    onSuccess: (_, { carId, archive }) => {
      const archivedAt = archive ? new Date().toISOString() : null;
      qc.setQueryData<CarsResponse>(carsKey(userId), (data) =>
        data && { cars: data.cars.map((car) => car.id === carId ? { ...car, archivedAt } : car) },
      );
      if (archive) void qc.invalidateQueries({ queryKey: queryKeys.family(userId) });
      void qc.invalidateQueries({ queryKey: carKey(userId, carId) });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
      return qc.invalidateQueries({ queryKey: carsKey(userId) });
    },
  });
}
