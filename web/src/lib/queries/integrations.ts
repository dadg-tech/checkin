import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CalendarFeedRequest, CalendarFeedState, InboundDraftBatchItem, InboundEmailStatusResponse, SessionResponse } from "@shared/types";
import { ApiError, api, createCarApi } from "../api.ts";
import { carKey, useCarScope } from "../car-scope.ts";
import { bankQueries, invalidateCarQueries, isActiveUser, queryKeys } from "./keys.ts";

function currentSessionUserId(qc: QueryClient): number | undefined {
  return qc.getQueryData<SessionResponse>(queryKeys.session)?.user?.id;
}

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
    onMutate: () => ({ userId: currentSessionUserId(qc) }),
    onSuccess: async (response, _body, context) => {
      if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
      await qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
      if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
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
    onMutate: () => ({ userId: currentSessionUserId(qc) }),
    onSuccess: async (updated, _body, context) => {
      if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
      await qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
      if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
      qc.setQueryData<CalendarFeedState>(queryKeys.calendarFeed, updated);
    },
    onError: async (err, _body, context) => {
      if (err instanceof ApiError && err.status === 404) {
        if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
        await qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
        if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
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
    onMutate: () => ({ userId: currentSessionUserId(qc) }),
    onSuccess: async (_response, _variables, context) => {
      if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
      await qc.cancelQueries({ queryKey: queryKeys.calendarFeed });
      if (context?.userId === undefined || !isActiveUser(qc, context.userId)) return;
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

function useInboundDraftCache(carId: number) {
  const { userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = inboundEmailKey(userId, carId);
  return {
    async updatePending(removed: number[]) {
      await qc.cancelQueries({ queryKey });
      qc.setQueryData<InboundEmailStatusResponse>(queryKey, current => current && ({
        ...current, pendingDrafts: current.pendingDrafts.filter(({ id }) => !removed.includes(id)),
      }));
      void qc.invalidateQueries({ queryKey });
    },
    refreshJournal() {
      void invalidateCarQueries(qc, suffix => [...carKey(userId, carId), ...suffix], [...bankQueries, ["document-inbox"]]);
    },
  };
}

export function useConfirmInboundEmailDraftMutation(carId: number) {
  const cache = useInboundDraftCache(carId);
  return useMutation({
    mutationFn: ({ draftId, ...options }: InboundDraftBatchItem) => createCarApi(carId).confirmInboundEmailDraft(draftId, options),
    networkMode: "always",
    onSuccess: async (_expense, { draftId }) => {
      await cache.updatePending([draftId]);
      cache.refreshJournal();
    },
  });
}

export function useConfirmInboundEmailDraftBatchMutation(carId: number) {
  const cache = useInboundDraftCache(carId);
  return useMutation({
    mutationFn: (items: InboundDraftBatchItem[]) => createCarApi(carId).confirmInboundEmailDraftBatch(items),
    networkMode: "always",
    onSuccess: async ({ results }) => {
      const confirmed = results.filter(result => result.status !== "error");
      await cache.updatePending(confirmed.map(result => result.draftId));
      if (confirmed.length) cache.refreshJournal();
    },
  });
}

export function useUndoInboundEmailDraftMutation(carId: number) {
  const cache = useInboundDraftCache(carId);
  return useMutation({
    mutationFn: ({ draftId, confirmationId }: { draftId: number; confirmationId: string }) =>
      createCarApi(carId).undoInboundEmailDraft(draftId, { confirmationId }),
    networkMode: "always",
    onSuccess: async () => {
      await cache.updatePending([]);
      cache.refreshJournal();
    },
  });
}

export function useDismissInboundEmailDraftMutation(carId: number) {
  const cache = useInboundDraftCache(carId);
  return useMutation({
    mutationFn: (draftId: number) => createCarApi(carId).dismissInboundEmailDraft(draftId),
    networkMode: "always",
    onSuccess: (_result, draftId) => cache.updatePending([draftId]),
  });
}
