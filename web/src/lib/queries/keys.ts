import { useMutation, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type {
  CarsResponse,
  ExpenseCategory,
  ExpenseSummaryPeriod,
  GarageCohortMode,
  GarageRoleFilter,
  MonthlySummaryResponse,
  SearchScope,
  SessionResponse,
} from "@shared/types";
import { carsKey, useCarScope } from "../car-scope.ts";
import { clearWorkshopDrafts } from "../visit-draft.ts";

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
  assistantStatus: ["assistantStatus"] as const,
  voiceStatus: ["voiceStatus"] as const,
  mobileRecords: ["mobile-records"] as const,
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
  calendarFeed: ["calendarFeed"] as const,
  inboundEmail: ["inboundEmail"] as const,
  savedPlaces: ["saved-places"] as const,
  savedPlaceHistory: ["saved-places", "history"] as const,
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
  monthlyReport: (month?: string) => ["monthlyReport", month ?? "latest"] as const,
  recommendations: ["recommendations"] as const,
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
  search: (params: { q?: string; category?: ExpenseCategory; from?: string; to?: string; type?: SearchScope; limit?: number }) =>
    ["search", params.q ?? "", params.category ?? "", params.from ?? "", params.to ?? "", params.type ?? "all", params.limit ?? ""] as const,
  analytics: analyticsKey,
  monthlyAnalytics: (month: string) => [...analyticsKey, "monthly", month] as const,
  fuelHistory: (month: string) => [...analyticsKey, "fuel", month] as const,
  compare: (params: { from: string; to: string; compareFrom?: string; compareTo?: string; category?: ExpenseCategory }) =>
    [...analyticsKey, "compare", params.from, params.to, params.compareFrom ?? "", params.compareTo ?? "", params.category ?? ""] as const,
  templates: ["templates"] as const,
};

// Only the overview and journal can immediately reflect a confirmed write.
// Derived analytics (category shares, ownership costs) stay on one snapshot.
export type SummarySnapshot = MonthlySummaryResponse & { overviewTotalKopecks?: number };

export function isActiveUser(qc: QueryClient, userId: number | undefined): boolean {
  return qc.getQueryData<SessionResponse>(queryKeys.session)?.user?.id === userId;
}

export const lastMileageCaptureByCar = new Map<string, number | null>();

export function clearAccountQueries(qc: QueryClient) {
  const userId = qc.getQueryData<SessionResponse>(queryKeys.session)?.user?.id;
  if (userId) clearWorkshopDrafts(userId);
  lastMileageCaptureByCar.clear();
  qc.removeQueries({ queryKey: ["account"] });
  qc.removeQueries({ queryKey: queryKeys.calendarFeed });
}

export function prepareSession(qc: QueryClient, { cars, ...session }: SessionResponse): SessionResponse {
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

export async function installSession(qc: QueryClient, session: SessionResponse) {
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

export const odometerQueries = [queryKeys.history, queryKeys.car, queryKeys.odometer, queryKeys.warranties, queryKeys.maintenance, ["summary"]];

const expenseSnapshotQueries = [
  ...odometerQueries, queryKeys.retrofitProjects, queryKeys.expenses(), queryKeys.trips, ["search"], queryKeys.analytics,
  ["monthlyReport"], queryKeys.recommendations, queryKeys.savedPlaceHistory,
];
export const expenseQueries = [...expenseSnapshotQueries, queryKeys.serviceMap];
export const deleteExpenseQueries = [...expenseSnapshotQueries, queryKeys.serviceLogs, queryKeys.supplies, queryKeys.tires, queryKeys.serviceBook, ["estimates"], queryKeys.parts, ["workOrders"]];

export const workQueries = [
  queryKeys.history,
  queryKeys.parts,
  queryKeys.serviceBook,
  queryKeys.warranties,
  queryKeys.maintenance,
  queryKeys.supplies,
  ["search"],
  queryKeys.issues,
  queryKeys.serviceLogs,
  queryKeys.savedPlaceHistory,
  queryKeys.expenses(),
  ["summary"],
  queryKeys.analytics,
  queryKeys.car,
  queryKeys.odometer,
  queryKeys.trips,
  queryKeys.reminders,
];

export const maintenanceQueries = [queryKeys.maintenance, queryKeys.reminders, ["summary"], queryKeys.recommendations];
export const attachmentQueries = [["attachments"], queryKeys.history, queryKeys.serviceBook, queryKeys.warranties, queryKeys.expenses(), ["summary"], queryKeys.serviceLogs, queryKeys.savedPlaceHistory, ["search"]];

export const bankQueries = [...expenseQueries, ["bankImports"]];

// A chat action can change a fresh cache while the Mini App is minimized.
// Mark hidden tabs stale as well, and reuse any focus refetch already in flight.
export function refreshJournal(qc: QueryClient, key: (suffix: QueryKey) => QueryKey) {
  for (const suffix of bankQueries) {
    void qc.invalidateQueries({ queryKey: key(suffix) }, { cancelRefetch: false });
  }
}

export function invalidateCarQueries(qc: QueryClient, key: (suffix: QueryKey) => QueryKey, queries: readonly QueryKey[]) {
  return Promise.all(queries.map((suffix) => qc.invalidateQueries({ queryKey: key(suffix), refetchType: "active" })));
}

export function useGarageMutation<Result, Variables>(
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
