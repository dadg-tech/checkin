import { useQueries } from "@tanstack/react-query";
import type { Expense, Trip } from "@shared/types";
import { useCarScope } from "./car-scope.ts";
import { todayIso } from "./date.ts";
import { queryKeys, useExpenseQuery, useTripsQuery } from "./queries.ts";

const none: Trip[] = [];

export function useExpenseTrips(expense: Expense | null, enabled = true) {
  const { api, key } = useCarScope();
  const trips = useTripsQuery(false, enabled);
  const options = trips.data?.items ?? none;
  const inherited = enabled && expense?.tripId == null ? expense?.refundOfExpenseId : null;
  const original = useExpenseQuery(inherited ?? null);
  const source = inherited ? original.data : expense;
  // For legacy entries the date only narrows the search. The server also checks
  // entry-ID boundaries, including refunds inherited from an earlier payment.
  const explicit = expense?.tripId ?? source?.tripId;
  const today = todayIso();
  const candidates = !enabled || !source || explicit != null ? none
    : options.filter(trip => trip.startDate <= source.date && source.date <= (trip.endDate ?? today));
  const membership = useQueries({ queries: candidates.map(trip => ({
    queryKey: key([...queryKeys.trips, trip.id, "expenses"]),
    queryFn: ({ signal }) => api.getTripExpenses(trip.id, signal),
  })) });
  const linked = explicit != null ? options.filter(trip => trip.id === explicit)
    : candidates.filter((_, index) => membership[index]?.data?.items.some(item => item.id === expense?.id));
  const failed = trips.isError ? trips : original.isError ? original : membership.find(query => query.isError);
  return { options, linked, failed, loading: trips.isLoading || original.isLoading || membership.some(query => query.isLoading) };
}
