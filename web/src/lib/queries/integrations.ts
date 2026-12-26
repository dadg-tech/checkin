import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CalendarFeedRequest, CalendarFeedState, InboundEmailStatusResponse } from "@shared/types";
import { ApiError, api, createCarApi } from "../api.ts";
import { carKey, useCarScope } from "../car-scope.ts";
import { queryKeys } from "./keys.ts";

export function useCalendarFeedQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.calendarFeed,
    queryFn: ({ signal }) => api.getCalendarFeed(signal),
    enabled,
    gcTime: 0,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useCreateCalendarFeedMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CalendarFeedRequest = {}) => api.createCalendarFeed(body),
    networkMode: "always",
    onSuccess: (response) => {
      void qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
      const { path: _path, ...state } = response;
      qc.setQueryData<CalendarFeedState>(queryKeys.calendarFeed, state);
    },
  });
}

export function useUpdateCalendarFeedMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CalendarFeedRequest) => api.updateCalendarFeed(body),
    networkMode: "always",
    onSuccess: (updated) => {
      void qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
      qc.setQueryData<CalendarFeedState>(queryKeys.calendarFeed, updated);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 404) {
        void qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
        qc.setQueryData<CalendarFeedState>(queryKeys.calendarFeed, (current) => current
          ? { ...current, active: false, createdAt: null, updatedAt: null }
          : current);
      }
    },
  });
}

export function useDeleteCalendarFeedMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.deleteCalendarFeed(),
    networkMode: "always",
    onSuccess: () => {
      void qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
      qc.setQueryData<CalendarFeedState>(queryKeys.calendarFeed, (current) => current
        ? { ...current, active: false, createdAt: null, updatedAt: null }
        : current);
    },
  });
}

function inboundEmailKey(userId: number, carId: number) {
  return [...carKey(userId, carId), ...queryKeys.inboundEmail] as const;
}

export function useInboundEmailQuery(carId: number, enabled: boolean) {
  const { userId } = useCarScope();
  return useQuery({
    queryKey: inboundEmailKey(userId, carId),
    queryFn: ({ signal }) => createCarApi(carId).getInboundEmail(signal),
    enabled,
    gcTime: 0,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useCreateInboundEmailAddressMutation(carId: number) {
  const { userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = inboundEmailKey(userId, carId);
  return useMutation({
    mutationFn: () => createCarApi(carId).createInboundEmailAddress(),
    networkMode: "always",
    onSuccess: (created) => {
      qc.setQueryData<InboundEmailStatusResponse>(queryKey, (current) => current
        ? { ...current, address: created.address, lastReceivedAt: null }
        : current);
    },
  });
}

export function useDeleteInboundEmailAddressMutation(carId: number) {
  const { userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = inboundEmailKey(userId, carId);
  return useMutation({
    mutationFn: () => createCarApi(carId).deleteInboundEmailAddress(),
    networkMode: "always",
    onSuccess: () => {
      qc.setQueryData<InboundEmailStatusResponse>(queryKey, (current) => current
        ? { ...current, address: "", lastReceivedAt: null }
        : current);
    },
  });
}

export function useConfirmInboundEmailDraftMutation(carId: number) {
  const { userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = inboundEmailKey(userId, carId);
  return useMutation({
    mutationFn: (draftId: number) => createCarApi(carId).confirmInboundEmailDraft(draftId),
    networkMode: "always",
    onSuccess: (_expense, draftId) => {
      qc.setQueryData<InboundEmailStatusResponse>(queryKey, (current) => current
        ? { ...current, pendingDrafts: current.pendingDrafts.filter(({ id }) => id !== draftId) }
        : current);
    },
  });
}

export function useDismissInboundEmailDraftMutation(carId: number) {
  const { userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = inboundEmailKey(userId, carId);
  return useMutation({
    mutationFn: (draftId: number) => createCarApi(carId).dismissInboundEmailDraft(draftId),
    networkMode: "always",
    onSuccess: (_result, draftId) => {
      qc.setQueryData<InboundEmailStatusResponse>(queryKey, (current) => current
        ? { ...current, pendingDrafts: current.pendingDrafts.filter(({ id }) => id !== draftId) }
        : current);
    },
  });
}
