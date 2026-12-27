import { useMemo } from "react";
import type { Expense, ServiceLog } from "@shared/types";
import { useExpenseHistoryQuery, useServiceLogsQuery } from "../../lib/queries.ts";

const noExpenses: Expense[] = [];
const noLogs: ServiceLog[] = [];

export function usePlaceHistory(enabled: boolean) {
  const expenses = useExpenseHistoryQuery(enabled);
  const logs = useServiceLogsQuery(enabled);
  const expenseItems = useMemo(() => expenses.data?.items ?? noExpenses, [expenses.data]);
  const logItems = useMemo(() => logs.data?.items ?? noLogs, [logs.data]);
  return {
    expenses: expenseItems,
    serviceLogs: logItems,
    loading: enabled && (expenses.isLoading || logs.isLoading),
    error: expenses.error ?? logs.error,
    fetching: expenses.isFetching || logs.isFetching,
    retry: () => {
      void expenses.refetch();
      void logs.refetch();
    },
  };
}
