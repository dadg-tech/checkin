import { useEffect } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CarCheatSheet,
  CarsResponse,
  CreateOdometerRequest,
  InsurancePolicy,
  InsurancePolicyInput,
  MarketSelection,
  OnboardingRequest,
  SaveCarPassportRequest,
  StoredTelemetryEvent,
  StudioLight,
  UpdateCarRequest,
  VoiceStatusResponse,
} from "@shared/types";
import { api } from "../api.ts";
import { request } from "../api/http.ts";
import { carsKey, useCarScope } from "../car-scope.ts";
import { loadOfflineCheatSheet, saveOfflineCheatSheet, type CheatSheetContext } from "../cheat-sheet-cache.ts";
import { isActiveUser, lastMileageCaptureByCar, queryKeys } from "./keys.ts";

export function carOptions({ api: carApi, key }: ReturnType<typeof useCarScope>) {
  return queryOptions({
    queryKey: key(queryKeys.car),
    queryFn: ({ signal }) => carApi.getCar(signal),
    staleTime: 30_000,
  });
}

export function useCarQuery() {
  return useQuery(carOptions(useCarScope()));
}

export function carPassportOptions({ api: carApi, key }: ReturnType<typeof useCarScope>) {
  return queryOptions({
    queryKey: key(queryKeys.carPassport),
    queryFn: ({ signal }) => carApi.getCarPassport(signal),
    staleTime: 30_000,
    networkMode: "always",
  });
}

export function useCarPassportQuery(enabled: boolean) {
  return useQuery({ ...carPassportOptions(useCarScope()), enabled });
}

export function carCheatSheetOptions({ api: carApi, key }: ReturnType<typeof useCarScope>) {
  return queryOptions({
    queryKey: key(queryKeys.cheatSheet),
    queryFn: ({ signal }) => carApi.getCarCheatSheet(signal),
    staleTime: 30_000,
    networkMode: "always",
    retry: false,
  });
}

export function useCarCheatSheetQuery(enabled: boolean) {
  return useQuery({ ...carCheatSheetOptions(useCarScope()), enabled });
}

export function useAssistantStatusQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.assistantStatus),
    queryFn: ({ signal }) => carApi.getAssistant(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useMobileRecordsQuery(options?: { enabled?: boolean; staleTime?: number }) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.mobileRecords),
    queryFn: ({ signal }) => carApi.getMobileRecords(signal),
    enabled: options?.enabled ?? true,
    ...(options?.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
  });
}

export function useVoiceStatusQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery<VoiceStatusResponse>({
    queryKey: key(queryKeys.voiceStatus),
    queryFn: ({ signal }) => carApi.voiceStatus(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useMarketQuery() {
  const { api: carApi, key, currency } = useCarScope();
  return useQuery({
    enabled: currency === "RUB",
    queryKey: key(queryKeys.market),
    queryFn: ({ signal }) => carApi.getMarket(signal),
    staleTime: 60_000,
    retry: false,
  });
}

export function useMarketModelsQuery() {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.marketModels),
    queryFn: ({ signal }) => carApi.getMarketModels(signal),
    staleTime: 3_600_000,
    retry: false,
  });
}

export function useSetMarketMutation() {
  const { api: carApi, key, userId } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (selection: MarketSelection | null) => carApi.setMarket(selection),
    onSuccess: async (response) => {
      const queryKey = key(queryKeys.market);
      await qc.cancelQueries({ queryKey });
      if (isActiveUser(qc, userId)) {
        qc.setQueryData(queryKey, response);
      }
    },
  });
}

export function useOdometerQuery(enabled: boolean) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(queryKeys.odometer),
    queryFn: ({ signal }) => carApi.getOdometer(signal),
    enabled,
    staleTime: 30_000,
  });
}

export function useCarHistoryQuery(year: string) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key([...queryKeys.history, year]),
    queryFn: ({ signal }) => api.getHistory(year, signal),
  });
}

export function useOnboardingMutation(carId: number) {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: OnboardingRequest) => carApi.finishOnboarding(body),
    networkMode: "always",
    onSuccess: (_, body) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData<CarsResponse>(carsKey(userId), (data) =>
        data && { cars: data.cars.map((car) => car.id === carId
          ? { ...car, onboardingPending: false, ...("skip" in body ? {} : { name: body.name, currency: body.currency ?? car.currency }) }
          : car) },
      );
      void qc.invalidateQueries({ queryKey: carsKey(userId) });
      if (!("skip" in body)) void qc.invalidateQueries({ queryKey: key([]) });
    },
  });
}

export function useBmwCatalogQuery(enabled: boolean) {
  return useQuery({
    queryKey: ["bmw-catalog"],
    queryFn: () => import("../bmw-catalog.ts"),
    enabled,
    staleTime: Infinity,
    networkMode: "always",
    retry: false,
  });
}

export function useBmwCoversQuery(enabled: boolean) {
  return useQuery({
    queryKey: ["bmw-covers"],
    enabled,
    staleTime: 60 * 60 * 1000,
    queryFn: ({ signal }) => api.getBmwCovers(signal),
  });
}

export function useUpdateCarMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (body: UpdateCarRequest) => carApi.updateCar(body),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
      void qc.invalidateQueries({ queryKey: carsKey(userId) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.carPassport) });
    },
  });
}

export function useSaveCarPassportMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveCarPassportRequest) => carApi.saveCarPassport(body),
    networkMode: "always",
    onSuccess: async (passport, { profile }) => {
      if (!isActiveUser(qc, userId)) return;
      const passportKey = key(queryKeys.carPassport);
      await qc.cancelQueries({ queryKey: passportKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(passportKey, passport);
      if (profile) void qc.invalidateQueries({ queryKey: carsKey(userId) });
      await qc.invalidateQueries({ queryKey: key(queryKeys.car) });
    },
  });
}

export type SaveCarCheatSheetVariables = CarCheatSheet | { sheet: CarCheatSheet; context?: CheatSheetContext };

export function useSaveCarCheatSheetMutation() {
  const { userId, carId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveCarCheatSheetVariables) =>
      carApi.saveCarCheatSheet("sheet" in input ? input.sheet : input),
    networkMode: "always",
    onSuccess: async (saved, input) => {
      if (!isActiveUser(qc, userId)) return;
      const cheatKey = key(queryKeys.cheatSheet);
      await qc.cancelQueries({ queryKey: cheatKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(cheatKey, saved);
      const context = ("sheet" in input ? input.context : undefined) ??
        loadOfflineCheatSheet(userId, carId)?.context;
      if (context) saveOfflineCheatSheet({ userId, carId, sheet: saved, context });
      void qc.invalidateQueries({ queryKey: cheatKey });
      void qc.invalidateQueries({ queryKey: key(queryKeys.car) });
    },
  });
}

function useInsurancePolicyMutation<TVariables>(mutationFn: (variables: TVariables) => Promise<InsurancePolicy>) {
  const { userId, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    networkMode: "always",
    onSuccess: async (policy) => {
      if (!isActiveUser(qc, userId)) return;
      const passportKey = key(queryKeys.carPassport);
      await qc.cancelQueries({ queryKey: passportKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(passportKey, (current: { insurancePolicies?: InsurancePolicy[] } | undefined) => {
        if (!current) return current;
        const existing = current.insurancePolicies ?? [];
        const found = existing.some((item) => item.id === policy.id);
        return {
          ...current,
          insurancePolicies: found
            ? existing.map((item) => (item.id === policy.id ? policy : item))
            : [...existing, policy],
        };
      });
      await qc.invalidateQueries({ queryKey: passportKey });
    },
  });
}

export function useCreateInsurancePolicyMutation() {
  const { api } = useCarScope();
  return useInsurancePolicyMutation((body: InsurancePolicyInput) => api.createInsurancePolicy(body));
}

export function useUpdateInsurancePolicyMutation() {
  const { api } = useCarScope();
  return useInsurancePolicyMutation(({ id, body }: { id: number; body: InsurancePolicyInput }) => api.updateInsurancePolicy(id, body));
}

export function useUploadCarPhotoMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (file: File) => carApi.uploadCarPhoto(file),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
    },
  });
}

export function useDeleteCarPhotoMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: () => carApi.deleteCarPhoto(),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
    },
  });
}

export function useStudioCoverStatusQuery(enabled = true) {
  const { api: carApi, key } = useCarScope();
  return useQuery({
    queryKey: key(["studio-cover-status"]),
    queryFn: ({ signal }) => carApi.getStudioCoverStatus(signal),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useGenerateStudioCoverPreviewMutation() {
  const { api: carApi } = useCarScope();
  return useMutation({
    networkMode: "always",
    mutationFn: (file?: File) => carApi.generateStudioCoverPreview(file),
  });
}

export function useApplyStudioCoverMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ previewId, studioLights }: { previewId: string; studioLights?: StudioLight[] }) =>
      carApi.applyStudioCover(previewId, studioLights),
    onSuccess: (car) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), car);
    },
  });
}

export function useCreateOdometerMutation() {
  const { userId, api: carApi, key } = useCarScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }: { body: CreateOdometerRequest; idempotencyKey?: string }) =>
      carApi.createOdometer(body, idempotencyKey),
    networkMode: "always",
    onSuccess: (result) => {
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData(key(queryKeys.car), result.car);
      void qc.invalidateQueries({ queryKey: key(queryKeys.trips) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.history) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.odometer) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.warranties) });
      void qc.invalidateQueries({ queryKey: key(queryKeys.maintenance) });
      void qc.invalidateQueries({ queryKey: key(["summary"]) });
    },
  });
}

export function useLatestTelemetryQuery(enabled = true) {
  const { carId, key } = useCarScope();
  return useQuery({
    queryKey: key(["telemetry", "latest"]),
    queryFn: ({ signal }) => request<StoredTelemetryEvent | null>(`/api/v1/cars/${carId}/telemetry/latest`, { signal }),
    enabled,
    retry: false,
  });
}

export function useLatestMileageCapture(enabled: boolean) {
  const { carId, key } = useCarScope();
  return useQuery({
    queryKey: key(["telemetry", "mileage-capture"]),
    queryFn: ({ signal }) => request<StoredTelemetryEvent | null>(
      `/api/v1/cars/${carId}/telemetry/latest?source=home_assistant`, { signal },
    ),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useMileageForecastRefresh(enabled: boolean) {
  const { userId, carId, key } = useCarScope();
  const queryClient = useQueryClient();
  const { data } = useLatestMileageCapture(enabled);
  const captureId = data === undefined ? undefined : (data?.id ?? null);
  useEffect(() => {
    if (captureId === undefined) return;
    const scopeKey = `${userId}:${carId}`;
    if (!lastMileageCaptureByCar.has(scopeKey)) {
      lastMileageCaptureByCar.set(scopeKey, captureId);
      return;
    }
    const previous = lastMileageCaptureByCar.get(scopeKey);
    if (captureId === null || previous === captureId) return;
    lastMileageCaptureByCar.set(scopeKey, captureId);
    for (const queryKey of [queryKeys.car, queryKeys.odometer, queryKeys.history, queryKeys.maintenance, ["summary"]]) {
      void queryClient.invalidateQueries({ queryKey: key(queryKey) });
    }
  }, [captureId, userId, carId, key, queryClient]);
}
