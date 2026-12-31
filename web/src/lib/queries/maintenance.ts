import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CompleteMaintenanceRequest,
  CreateInspectionRequest,
  CreateIssueRequest,
  CreateMaintenanceItemRequest,
  CreateServiceLogRequest,
  CreateSupplyRequest,
  CreateSymptomRequest,
  InspectionTemplateInput,
  IssueStatus,
  PilotBoard,
  PilotDraft,
  PilotRequest,
  PostponeMaintenanceRequest,
  RecommendationAction,
  RecommendationListResponse,
  ResolveIssueRequest,
  TireChangeoverInput,
  TireSeason,
  TireSetDetails,
  UpdateIssueRequest,
  UpdateMaintenanceItemRequest,
  WarrantyInput,
} from "@shared/types";
import { offerPush } from "../notification-channels.ts";
import { ApiError } from "../api.ts";
import { useCarScope } from "../car-scope.ts";
import {
  invalidateCarQueries,
  isActiveUser,
  maintenanceQueries,
  queryKeys,
  useGarageMutation,
  workQueries,
} from "./keys.ts";

export function useMaintenanceQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({ queryKey: key(queryKeys.maintenance), queryFn: ({ signal }) => carApi.getMaintenance(signal), enabled });
}

export function useRecommendationsQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.recommendations),
    queryFn: ({ signal }) => carApi.getRecommendations(signal),
    enabled,
    staleTime: 30_000,
  });
}

export function useRecommendationActionMutation() {
  const { api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  const recommendationsKey = key(queryKeys.recommendations);
  return useMutation({
    mutationFn: ({ key: recKey, action }: { key: string; action: RecommendationAction }) =>
      carApi.actRecommendation(recKey, action),
    networkMode: "always",
    onSuccess: (list: RecommendationListResponse) => {
      qc.setQueryData(recommendationsKey, list);
      return invalidateCarQueries(qc, key, [queryKeys.maintenance, ["monthlyReport"]]);
    },
  });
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
    if (request.state === "confirmed") void invalidateCarQueries(qc, key, workQueries);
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

export function useCreateMaintenanceItemMutation() {
  const { api: carApi, userId } = useCarScope();
  return useGarageMutation(
    async (body: CreateMaintenanceItemRequest) => {
      const item = await carApi.createMaintenanceItem(body);
      if (item.dueDate || item.dueOdometerKm != null) offerPush(userId);
      return item;
    },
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
    queryKeys.maintenance, queryKeys.history, queryKeys.issues, queryKeys.serviceLogs, queryKeys.savedPlaceHistory, queryKeys.reminders, ["summary"],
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
  return useGarageMutation(carApi.deleteIssue, [queryKeys.issues, queryKeys.history, queryKeys.serviceLogs, queryKeys.savedPlaceHistory, queryKeys.serviceMap, queryKeys.maintenance]);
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

export function tiresOptions({ api: carApi, key }: ReturnType<typeof useCarScope>) {
  return queryOptions({
    queryKey: key(queryKeys.tires),
    queryFn: ({ signal }) => carApi.getTires(signal),
    staleTime: 30_000,
  });
}

export function useTiresQuery(enabled = true) {
  return useQuery({ ...tiresOptions(useCarScope()), enabled });
}

export function useSaveTiresMutation() {
  const { api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (input:
      | { season: TireSeason; details: TireSetDetails }
      | { changeover: TireChangeoverInput; id?: number },
    ) => "details" in input
      ? carApi.updateTireSet(input.season, input.details)
      : carApi.saveTireChangeover(input.changeover, input.id),
    onSuccess: () => invalidateCarQueries(qc, key, [queryKeys.tires, queryKeys.history, queryKeys.serviceMap, ["summary"]]),
  });
}
