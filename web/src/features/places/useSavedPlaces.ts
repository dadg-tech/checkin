import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SavedPlacesResponse } from "@shared/types";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useOfflineQueue } from "../../lib/offline-queue-context.tsx";
import { queryKeys, useSavedPlacesQuery } from "../../lib/queries.ts";
import {
  clearSavedPlaceConflicts,
  loadSavedPlaceConflicts,
  loadSavedPlaces,
  loadSavedPlacesPendingMeta,
  markSavedPlacesPending,
  nextSavedPlacesRevision,
  observeSavedPlaces,
  parseSavedPlaces,
  saveSavedPlaces,
  type SavedPlace,
} from "../../lib/saved-places.ts";

export function useSavedPlaces(userId: number, carId: number, carName = "") {
  const scopeKey = `${userId}:${carId}`;
  const queryClient = useQueryClient();
  const { key: carScopedKey } = useCarScope();
  const queryKey = carScopedKey(queryKeys.savedPlaces);
  const query = useSavedPlacesQuery();
  const { operations, enqueueSavedPlaces } = useOfflineQueue();
  const [state, setState] = useState(() => ({
    scopeKey,
    places: loadSavedPlaces(userId, carId),
    conflicts: loadSavedPlaceConflicts(userId, carId),
  }));
  const lastApplied = useRef("");
  const optimistic = useRef<{ scopeKey: string; response: SavedPlacesResponse } | null>(null);
  const unsynced = operations.some((operation) =>
    operation.carId === carId && operation.payload.kind === "savedPlaces" && operation.state.status !== "synced");
  const queueName = carName.trim() || `#${carId}`;

  useEffect(() => {
    const refresh = () => setState({
      scopeKey,
      places: loadSavedPlaces(userId, carId),
      conflicts: loadSavedPlaceConflicts(userId, carId),
    });
    refresh();
    return observeSavedPlaces(refresh);
  }, [scopeKey, userId, carId]);

  useEffect(() => {
    const data = query.data;
    if (!data) return;
    if (loadSavedPlacesPendingMeta(userId, carId) !== null || unsynced) return;
    if (optimistic.current?.scopeKey === scopeKey && optimistic.current.response === data) return;
    const marker = `${scopeKey}:${query.dataUpdatedAt}:${data.updatedAt ?? ""}`;
    if (lastApplied.current === marker) return;
    const local = loadSavedPlaces(userId, carId);
    if (data.updatedAt === null && local.length > 0) {
      const revision = nextSavedPlacesRevision(userId, carId);
      const response: SavedPlacesResponse = { places: local, updatedAt: null };
      optimistic.current = { scopeKey, response };
      markSavedPlacesPending(userId, carId, revision, []);
      queryClient.setQueryData<SavedPlacesResponse>(queryKey, response);
      void enqueueSavedPlaces({
        id: generateIdempotencyKey(), carId, carName: queueName, places: local, basePlaces: [], revision,
      }).catch(() => undefined);
      return;
    }
    optimistic.current = null;
    lastApplied.current = marker;
    saveSavedPlaces(userId, carId, data.places);
    setState({
      scopeKey,
      places: data.places,
      conflicts: loadSavedPlaceConflicts(userId, carId),
    });
  }, [query.data, query.dataUpdatedAt, queryKey, unsynced, scopeKey, userId, carId, queueName, queryClient, enqueueSavedPlaces]);

  const save = useCallback((next: SavedPlace[]) => {
    const parsed = parseSavedPlaces(next);
    if (!parsed) return false;
    // Each queued mutation is rebased on the previous local snapshot. The queue
    // sends saved-place operations in order, so this chains offline add -> edit
    // or add -> delete without resurrecting a pin or hiding remote changes.
    const basePlaces = loadSavedPlaces(userId, carId);
    if (!saveSavedPlaces(userId, carId, parsed)) return false;
    setState({
      scopeKey,
      places: parsed,
      conflicts: loadSavedPlaceConflicts(userId, carId),
    });
    const revision = nextSavedPlacesRevision(userId, carId);
    markSavedPlacesPending(userId, carId, revision, basePlaces);
    const response: SavedPlacesResponse = {
      places: parsed,
      updatedAt: queryClient.getQueryData<SavedPlacesResponse>(queryKey)?.updatedAt ?? null,
    };
    optimistic.current = { scopeKey, response };
    queryClient.setQueryData<SavedPlacesResponse>(queryKey, response);
    void enqueueSavedPlaces({
      id: generateIdempotencyKey(), carId, carName: queueName, places: parsed, basePlaces, revision,
    }).catch(() => undefined);
    return true;
  }, [userId, carId, scopeKey, queueName, queryClient, queryKey, enqueueSavedPlaces]);

  const resolveConflicts = useCallback((mode: "local" | "server") => {
    const conflicts = loadSavedPlaceConflicts(userId, carId);
    if (conflicts.length === 0) return true;
    if (mode === "server") {
      clearSavedPlaceConflicts(userId, carId);
      void queryClient.invalidateQueries({ queryKey });
      return true;
    }
    const next = loadSavedPlaces(userId, carId);
    for (const conflict of conflicts) {
      const index = next.findIndex(place => place.id === conflict.id);
      if (index >= 0) next.splice(index, 1);
      if (conflict.local) next.push(conflict.local);
    }
    if (!save(next)) return false;
    clearSavedPlaceConflicts(userId, carId);
    return true;
  }, [userId, carId, queryKey, queryClient, save]);

  return {
    places: state.scopeKey === scopeKey ? state.places : [],
    conflicts: state.scopeKey === scopeKey ? state.conflicts : [],
    save,
    resolveConflicts,
  };
}
