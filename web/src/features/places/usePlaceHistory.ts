import type { Expense, ServiceLog } from "@shared/types";
import { useSavedPlaceHistoryQuery } from "../../lib/queries.ts";

const noExpenses: Expense[] = [];
const noLogs: ServiceLog[] = [];

export function usePlaceHistory(enabled: boolean) {
  const history = useSavedPlaceHistoryQuery(enabled);
  return {
    expenses: history.data?.expenses ?? noExpenses,
    serviceLogs: history.data?.serviceLogs ?? noLogs,
    loading: enabled && history.isLoading,
    error: history.error,
    fetching: history.isFetching,
    retry: () => { void history.refetch(); },
  };
}
