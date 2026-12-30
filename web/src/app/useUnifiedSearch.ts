import { useMemo } from "react";
import { useDebounceValue } from "usehooks-ts";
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
  recentActionIds: readonly string[];
  isOnline: boolean;
  maintenance: MaintenanceItem[];
}

export interface UnifiedSearchState extends CommandSearchModel {
  searching: boolean;
  hasResults: boolean;
  incomplete: "offline" | "error" | null;
  retry: () => void;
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
  recentActionIds,
  isOnline,
  maintenance,
}: UnifiedSearchOptions): UnifiedSearchState {
  const queryClient = useQueryClient();
  const { key } = useCarScope();
  const trimmed = query.trim();
  const term = normalizeSearchQuery(query);
  const [debounced] = useDebounceValue(trimmed, SEARCH_DEBOUNCE_MS);
  const debouncedTerm = normalizeSearchQuery(debounced);
  const collectionReady = shouldLoadSearchCollections(debounced);
  const serverEnabled = shouldRunServerSearch(debounced, isOnline);
  const serverReady = serverEnabled && debouncedTerm === term;
  const searchQuery = useSearchQuery({ q: debounced, limit: SEARCH_SERVER_LIMIT }, serverEnabled);
  const records = useMobileRecordsQuery({ enabled: collectionReady, staleTime: 60_000 });
  const parts = usePartsQuery(collectionReady);

  const current = collectionReady && debouncedTerm === term;
  const cachedSearch = !isOnline && current
    ? queryClient.getQueryData<SearchResponse>(
      key(queryKeys.search({ q: debounced, limit: SEARCH_SERVER_LIMIT })) as readonly unknown[],
    )
    : undefined;

  const matched = serverReady ? searchQuery.data : cachedSearch;
  const local = !isOnline || (serverReady && searchQuery.isError);
  const expenses = matched?.expenses ?? (local ? readCachedExpenses(queryClient, key) : []);
  const serviceLogs = matched?.serviceLogs ?? (local
    ? queryClient.getQueryData<ServiceLogListResponse>(key(queryKeys.serviceLogs) as readonly unknown[])?.items ?? []
    : []);
  const serverMatched = matched !== undefined;
  const sources = [searchQuery, records, parts];
  const searching = shouldRunServerSearch(query, isOnline) && (!current || sources.some(source => source.isFetching));
  const incomplete = !shouldLoadSearchCollections(query) ? null
    : !isOnline || (current && sources.some(source => source.isPaused)) ? "offline"
    : current && sources.some(source => source.isError) ? "error" : null;

  const model = useMemo(() => buildCommandSearchModel({
    query,
    actions,
    recentActionIds,
    expenses,
    serviceLogs,
    maintenance,
    parts: parts.data?.items ?? [],
    notes: records.data?.notes ?? [],
    serverMatched,
  }), [query, actions, recentActionIds, expenses, serviceLogs, maintenance, parts.data?.items, records.data?.notes, serverMatched]);

  return {
    ...model,
    searching,
    incomplete,
    retry: () => {
      for (const source of sources) if (source.isError) void source.refetch();
    },
    hasResults: model.flat.length > 0,
  };
}
