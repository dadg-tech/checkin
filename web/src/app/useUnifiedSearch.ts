import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ExpenseListResponse,
  MaintenanceItem,
  SearchResponse,
  ServiceLogListResponse,
} from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import {
  queryKeys,
  useMobileRecordsQuery,
  usePartsQuery,
  useSearchQuery,
} from "../lib/queries.ts";
import {
  buildCommandSearchModel,
  normalizeSearchQuery,
  SEARCH_DEBOUNCE_MS,
  SEARCH_SERVER_LIMIT,
  shouldLoadSearchCollections,
  shouldRunServerSearch,
  type ActionSearchItem,
  type CommandSearchModel,
} from "./command-search-model.ts";

interface UnifiedSearchOptions {
  query: string;
  actions: ActionSearchItem[];
  isOnline: boolean;
  maintenance: MaintenanceItem[];
}

export interface UnifiedSearchState extends CommandSearchModel {
  searching: boolean;
  hasResults: boolean;
}

function useDebouncedValue(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (value === debounced) return;
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, debounced, delay]);
  return debounced;
}

function readCachedExpenses(
  queryClient: ReturnType<typeof useQueryClient>,
  scopeKey: (suffix: readonly unknown[]) => readonly unknown[],
): ExpenseListResponse["items"] {
  const byId = new Map<number, ExpenseListResponse["items"][number]>();
  for (const [, data] of queryClient.getQueriesData<ExpenseListResponse>({
    queryKey: scopeKey(queryKeys.expenses()),
  })) {
    if (!Array.isArray(data?.items)) continue;
    for (const expense of data.items) byId.set(expense.id, expense);
  }
  return [...byId.values()];
}

export function useUnifiedSearch({
  query,
  actions,
  isOnline,
  maintenance,
}: UnifiedSearchOptions): UnifiedSearchState {
  const queryClient = useQueryClient();
  const { key } = useCarScope();
  const trimmed = query.trim();
  const term = normalizeSearchQuery(query);
  const debounced = useDebouncedValue(trimmed, SEARCH_DEBOUNCE_MS);
  const debouncedTerm = normalizeSearchQuery(debounced);
  const collectionReady = shouldLoadSearchCollections(debounced);
  const serverEnabled = shouldRunServerSearch(debounced, isOnline);
  const serverReady = serverEnabled && debouncedTerm === term;
  const searchQuery = useSearchQuery({ q: debounced, limit: SEARCH_SERVER_LIMIT }, serverEnabled);
  const records = useMobileRecordsQuery({ enabled: collectionReady, staleTime: 60_000 });
  const parts = usePartsQuery(collectionReady);

  const cachedSearch = !isOnline && collectionReady
    ? queryClient.getQueryData<SearchResponse>(
      key(queryKeys.search({ q: debounced, limit: SEARCH_SERVER_LIMIT })) as readonly unknown[],
    )
    : undefined;

  const expenses = isOnline
    ? (serverReady ? searchQuery.data?.expenses ?? [] : [])
    : cachedSearch?.expenses ?? readCachedExpenses(queryClient, key);
  const serviceLogs = isOnline
    ? (serverReady ? searchQuery.data?.serviceLogs ?? [] : [])
    : cachedSearch?.serviceLogs
      ?? queryClient.getQueryData<ServiceLogListResponse>(key(queryKeys.serviceLogs) as readonly unknown[])?.items
      ?? [];

  const searching = shouldRunServerSearch(query, isOnline)
    && (!serverReady || searchQuery.isFetching || searchQuery.isPending);
  const serverMatched = isOnline ? serverReady : cachedSearch !== undefined;

  const model = useMemo(() => buildCommandSearchModel({
    query,
    actions,
    expenses,
    serviceLogs,
    maintenance,
    parts: parts.data?.items ?? [],
    notes: records.data?.notes ?? [],
    serverMatched,
  }), [query, actions, expenses, serviceLogs, maintenance, parts.data?.items, records.data?.notes, serverMatched]);

  return useMemo(() => ({
    ...model,
    searching,
    hasResults: model.flat.length > 0,
  }), [model, searching]);
}
