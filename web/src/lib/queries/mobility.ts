import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CarResponse,
  FinishTripRequest,
  ParkingStateResponse,
  RecordParkingExpenseRequest,
  StartParkingRequest,
  StartTripRequest,
  Trip,
  UpdateParkingRequest,
} from "@shared/types";
import { offerPush } from "../notification-channels.ts";
import { ApiError, createCarApi } from "../api.ts";
import { carKey, useCarScope } from "../car-scope.ts";
import {
  expenseQueries,
  invalidateCarQueries,
  isActiveUser,
  odometerQueries,
  queryKeys,
} from "./keys.ts";

export function useParkingQuery(carId: number) {
  const scope = useCarScope();
  return useQuery({
    queryKey: [...carKey(scope.userId, carId), ...queryKeys.parking],
    queryFn: ({ signal }) => createCarApi(carId).getActiveParking(signal),
    retry: false,
  });
}

type ParkingWrite =
  | { kind: "start"; body: StartParkingRequest; file?: File | null }
  | { kind: "update"; id: number; body: UpdateParkingRequest }
  | { kind: "photo"; id: number; file: File }
  | { kind: "expense"; id: number; body: RecordParkingExpenseRequest; key: string }
  | { kind: "finish"; id: number };

export function useParkingMutation() {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  const queryKey = key(queryKeys.parking);
  return useMutation({
    networkMode: "always",
    mutationFn: async (input: ParkingWrite) => {
      switch (input.kind) {
        case "start": return api.startParking(input.body, input.file);
        case "update": return api.updateParking(input.id, input.body);
        case "photo": return api.uploadParkingPhoto(input.id, input.file);
        case "expense": return (await api.recordParkingExpense(input.id, input.body, input.key)).session;
        case "finish": return api.finishParking(input.id);
      }
    },
    onSuccess: async (session, input) => {
      await qc.cancelQueries({ queryKey });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData<ParkingStateResponse>(queryKey, previous => {
        if (!session.endedAt) return { active: session };
        if (previous?.active?.id === session.id) return { active: null };
        return previous;
      });
      if (input.kind === "start" && session.expiresAt && !session.endedAt) offerPush(userId);
      if (input.kind === "expense") {
        void invalidateCarQueries(qc, key, [...expenseQueries, queryKeys.parking]);
        return;
      }
      void qc.invalidateQueries({ queryKey });
    },
    onError: (error, input) => {
      if (input.kind === "start" || input.kind === "update" || input.kind === "finish" ||
        error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 409)) {
        void qc.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useTripsQuery(activeOnly: boolean, enabled = true) {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  return useQuery({
    queryKey: key([...queryKeys.trips, activeOnly ? "active" : "all"]),
    enabled,
    queryFn: async ({ signal }) => {
      const list = await api.getTrips(activeOnly, signal);
      // The garage stays mounted behind the sheet. Reflect changes by other drivers there too.
      if (!activeOnly && !signal.aborted && isActiveUser(qc, userId)) {
        qc.setQueryData(key([...queryKeys.trips, "active"]), { items: list.items.filter((trip) => !trip.endDate) });
        const latest = list.items[0];
        const car = qc.getQueryData<CarResponse>(key(queryKeys.car));
        if (latest && car && latest.startOdometerKm + latest.distanceKm > car.odometerKm) {
          void invalidateCarQueries(qc, key, odometerQueries);
        }
      }
      return list;
    },
    retry: false,
  });
}

export function useTripExpensesQuery(id: number) {
  const { api, key } = useCarScope();
  return useQuery({
    queryKey: key([...queryKeys.trips, id, "expenses"]),
    queryFn: ({ signal }) => api.getTripExpenses(id, signal),
  });
}

export function useSaveTripMutation() {
  const { api, key, userId } = useCarScope();
  const qc = useQueryClient();
  const trips = key(queryKeys.trips);
  return useMutation({
    networkMode: "always",
    mutationFn: (input:
      | { idempotencyKey: string; body: StartTripRequest }
      | { id: number; body: FinishTripRequest },
    ) => "id" in input ? api.finishTrip(input.id, input.body) : api.startTrip(input.body, input.idempotencyKey),
    onSuccess: async (trip) => {
      await qc.cancelQueries({ queryKey: trips });
      if (!isActiveUser(qc, userId)) return;
      qc.setQueryData<{ items: Trip[] }>([...trips, "all"], (list) => list && ({
        items: [trip, ...list.items.filter((item) => item.id !== trip.id)],
      }));
      qc.setQueryData([...trips, "active"], { items: trip.endDate ? [] : [trip] });
      void invalidateCarQueries(qc, key, [queryKeys.trips, ...odometerQueries]);
    },
    onError: (error) => {
      // Another driver may have started or finished this trip in the meantime.
      const conflict = error instanceof ApiError && error.status === 409;
      void qc.invalidateQueries({ queryKey: conflict ? trips : [...trips, "active"] });
    },
  });
}
