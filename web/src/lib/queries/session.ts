import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  CarsResponse,
  GarageCohortMode,
  GarageRoleFilter,
  SessionResponse,
} from "@shared/types";
import { api, ApiError } from "../api.ts";
import { carKey, carsKey } from "../car-scope.ts";
import { clearOfflineEnvelope } from "../offline-envelope.ts";
import { clearOfflineQueueForUser } from "../offline-queue.ts";
import { unsubscribeBrowserPush } from "../web-push.ts";
import {
  clearAccountQueries,
  installSession,
  isActiveUser,
  prepareSession,
  queryKeys,
} from "./keys.ts";

export function sessionOptions(qc: QueryClient) {
  return queryOptions({
    queryKey: queryKeys.session,
    queryFn: async ({ signal }) => {
      const session = await api.getSession(signal);
      return signal.aborted ? session : prepareSession(qc, session);
    },
    staleTime: 60_000,
    refetchOnWindowFocus: "always",
    retryOnMount: false,
    retry: false,
    networkMode: "always",
  });
}

export function useSessionQuery() {
  return useQuery(sessionOptions(useQueryClient()));
}

export function useMiniAppLoginMutation(transfer = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (initData: string) => api.miniAppLogin(initData, transfer),
    onSuccess: (session) => installSession(qc, session),
    onError: (error) => {
      const session = qc.getQueryData<SessionResponse>(queryKeys.session);
      if (session && error instanceof ApiError && (error.code === "closed_beta" || error.code === "access_required")) {
        // A denied signed login clears the previous account.
        return installSession(qc, {
          authenticated: false, isAdmin: false, user: null, authModes: session.authModes,
        });
      }
    },
  });
}

export function useDevLoginMutation(currentUser?: Parameters<typeof api.devLogin>[0]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.devLogin(currentUser),
    onSuccess: (session) => installSession(qc, session),
  });
}

export function useUpdateNotificationsMutation(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.updateNotifications,
    networkMode: "always",
    onSuccess: (notifications, { cityCode }) => {
      qc.setQueryData<SessionResponse>(queryKeys.session, (session) => {
        if (session?.user?.id !== userId) return;
        return {
          ...session,
          user: {
            ...session.user,
            notifications,
            ...(cityCode === undefined ? {} : { cityCode, suggestedCityCode: undefined }),
          },
        };
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useMarkInterfaceTourMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => api.markInterfaceTourSeen({ version }),
    networkMode: "always",
    onMutate: async (version) => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      const previous = qc.getQueryData<SessionResponse>(queryKeys.session);
      qc.setQueryData<SessionResponse>(queryKeys.session, (session) => {
        if (!session?.user) return session;
        return { ...session, user: { ...session.user, interfaceTourVersion: version } };
      });
      return { previous };
    },
    onError: (_error, _version, context) => {
      if (context?.previous && isActiveUser(qc, context.previous.user?.id)) {
        qc.setQueryData(queryKeys.session, context.previous);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useLogoutMutation(onLoggedOut: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (scope: "all" | void) => {
      const endpoint = await unsubscribeBrowserPush().catch(() => null);
      if (endpoint) await api.unsubscribeWebPushEndpoint({ endpoint }).catch(() => undefined);
      await api.logout(scope === "all");
    },
    onSuccess: async () => {
      await qc.cancelQueries({ queryKey: queryKeys.session });
      onLoggedOut();
      clearAccountQueries(qc);
      clearOfflineEnvelope();
      const departed = qc.getQueryData<SessionResponse>(queryKeys.session)?.user?.id;
      if (departed !== undefined) void clearOfflineQueueForUser(departed);
      qc.setQueryData<SessionResponse>(queryKeys.session, (previous) =>
        previous && { ...previous, authenticated: false, isAdmin: false, user: null },
      );
      void qc.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useCarsQuery(userId: number, enabled = true) {
  return useQuery({
    queryKey: carsKey(userId),
    queryFn: ({ signal }) => api.getCars(signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useGarageOverviewQuery(
  userId: number,
  params: { month: string; role: GarageRoleFilter; cohort: GarageCohortMode },
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.garageOverview(userId, params.month, params.role, params.cohort),
    queryFn: ({ signal }) => api.getGarageOverview(params, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useCreateCarMutation(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.createCar,
    networkMode: "always",
    onSuccess: ({ car }) => {
      qc.setQueryData<CarsResponse>(carsKey(userId), (data) =>
        data && { cars: [...data.cars.filter((option) => option.id !== car.id), car] },
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
      return qc.invalidateQueries({ queryKey: carsKey(userId) });
    },
  });
}

export function useSetCarArchivedMutation(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ carId, archive }: { carId: number; archive: boolean }) => api.setCarArchived(carId, archive),
    networkMode: "always",
    onSuccess: (_, { carId, archive }) => {
      const archivedAt = archive ? new Date().toISOString() : null;
      qc.setQueryData<CarsResponse>(carsKey(userId), (data) =>
        data && { cars: data.cars.map((car) => car.id === carId ? { ...car, archivedAt } : car) },
      );
      if (archive) void qc.invalidateQueries({ queryKey: queryKeys.family(userId) });
      void qc.invalidateQueries({ queryKey: carKey(userId, carId) });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.session });
      return qc.invalidateQueries({ queryKey: carsKey(userId) });
    },
  });
}
