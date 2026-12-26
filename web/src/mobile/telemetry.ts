import { useQuery } from "@tanstack/react-query";
import type { StoredTelemetryEvent } from "@shared/types";
import { request } from "../lib/api/http.ts";
import { useCarScope } from "../lib/car-scope.ts";

export function useLatestTelemetry() {
  const { carId, key } = useCarScope();
  return useQuery({
    queryKey: key(["telemetry", "latest"]),
    queryFn: ({ signal }) => request<StoredTelemetryEvent | null>(`/api/v1/cars/${carId}/telemetry/latest`, { signal }),
    retry: false,
  });
}
