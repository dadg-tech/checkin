import { skipToken, useQuery } from "@tanstack/react-query";
import type { CommitWorkOrderRequest, WorkshopInput } from "@shared/types";
import { ApiError } from "../api.ts";
import { useCarScope } from "../car-scope.ts";
import { queryKeys, useGarageMutation, workQueries } from "./keys.ts";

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
    [...workQueries, queryKeys.serviceMap, ["estimates"], ["workOrders"]],
  );
}

export function usePartsPlanQuery(enabled: boolean) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.partsPlan), enabled, gcTime: 0, networkMode: "always",
    queryFn: ({ signal }) => api.getPartsPlan(signal),
  });
}

export function useRetrofitProjectsQuery(enabled = true) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.retrofitProjects),
    queryFn: ({ signal }) => api.getRetrofitProjects(signal),
    enabled,
    gcTime: 0,
    networkMode: "always",
  });
}

export function usePartsQuery(enabled = true) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.parts),
    queryFn: ({ signal }) => api.getParts(signal),
    enabled,
    gcTime: 0,
    networkMode: "always",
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
