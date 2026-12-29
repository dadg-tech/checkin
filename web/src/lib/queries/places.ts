import { useQuery } from "@tanstack/react-query";
import { useCarScope } from "../car-scope.ts";
import { queryKeys } from "./keys.ts";

export function useSavedPlacesQuery(enabled = true) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.savedPlaces),
    queryFn: ({ signal }) => api.getSavedPlaces(signal),
    enabled,
    staleTime: 15_000,
    retry: false,
    refetchOnReconnect: true,
  });
}

export function useSavedPlaceHistoryQuery(enabled: boolean) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.savedPlaceHistory),
    queryFn: ({ signal }) => api.getSavedPlaceHistory(signal),
    enabled,
    staleTime: 15_000,
  });
}
