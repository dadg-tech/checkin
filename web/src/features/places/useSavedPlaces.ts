import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SavedPlacesResponse } from "@shared/types";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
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
  saveSavedPlaceConflicts,
  saveSavedPlaces,
  type SavedPlace,
  type SavedPlaceConflict,
} from "../../lib/saved-places.ts";

export function useSavedPlaces(userId: number, carId: number, carName = "", onImportError?: () => void) {
  const scopeKey = `${userId}:${carId}`;
  const queryClient = useQueryClient();
  const { key: carScopedKey } = useCarScope();
  const queryKey = carScopedKey(queryKeys.savedPlaces);
  const query = useSavedPlacesQuery();
  const { canWriteSavedPlaces } = useGarageAccess();
  const { operations, enqueueSavedPlaces, isSavingSavedPlaces } = useOfflineQueue();
  const [state, setState] = useState(() => ({
    scopeKey,
    places: loadSavedPlaces(userId, carId),
    conflicts: loadSavedPlaceConflicts(userId, carId),
  }));
  const lastApplied = useRef("");
  const [failedImport, setFailedImport] = useState<string | null>(null);
  const optimistic = useRef<{ scopeKey: string; response: SavedPlacesResponse } | null>(null);
  const unsynced = operations.some((operation) =>
    operation.carId === carId && operation.payload.kind === "savedPlaces" && operation.state.status !== "synced");
  const queueName = carName.trim() || `#${carId}`;

  const persist = useCallback((places: SavedPlace[], basePlaces: SavedPlace[], resolved: SavedPlaceConflict[] = []) => {
    if (!canWriteSavedPlaces) return Promise.resolve(false);
    const revision = nextSavedPlacesRevision(userId, carId);
    return enqueueSavedPlaces({
      id: generateIdempotencyKey(), carId, carName: queueName, places, basePlaces, revision,
    }, () => {
      if ((loadSavedPlacesPendingMeta(userId, carId)?.revision ?? 0) > revision) return;
      markSavedPlacesPending(userId, carId, revision, basePlaces);
      saveSavedPlaces(userId, carId, places);
      if (resolved.length > 0) {
        const accepted = new Map(resolved.map(conflict => [conflict.id, JSON.stringify(conflict)]));
        const remaining = loadSavedPlaceConflicts(userId, carId)
          .filter(conflict => accepted.get(conflict.id) !== JSON.stringify(conflict));
        saveSavedPlaceConflicts(userId, carId, remaining);
      }
      const response = queryClient.setQueryData<SavedPlacesResponse>(queryKey, {
        places,
        updatedAt: queryClient.getQueryData<SavedPlacesResponse>(queryKey)?.updatedAt ?? null,
      });
      if (response) optimistic.current = { scopeKey, response };
      setState({ scopeKey, places, conflicts: loadSavedPlaceConflicts(userId, carId) });
      setFailedImport(null);
    });
  }, [userId, carId, scopeKey, queueName, queryClient, queryKey, enqueueSavedPlaces, canWriteSavedPlaces]);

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
    if (loadSavedPlacesPendingMeta(userId, carId) !== null || unsynced || isSavingSavedPlaces(carId)) return;
    if (optimistic.current?.scopeKey === scopeKey && optimistic.current.response === data) return;
    const marker = `${scopeKey}:${query.dataUpdatedAt}:${data.updatedAt ?? ""}`;
    if (lastApplied.current === marker) return;
    const local = loadSavedPlaces(userId, carId);
    if (data.updatedAt === null && local.length > 0) {
      if (!canWriteSavedPlaces || failedImport === scopeKey) return;
      lastApplied.current = marker;
      void persist(local, []).then(saved => {
        if (saved) return;
        setFailedImport(scopeKey);
        onImportError?.();
      });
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
  }, [query.data, query.dataUpdatedAt, unsynced, scopeKey, userId, carId, failedImport, isSavingSavedPlaces, persist, onImportError, canWriteSavedPlaces]);

  const save = useCallback(async (next: SavedPlace[], resolved?: SavedPlaceConflict[]) => {
    const parsed = parseSavedPlaces(next);
    if (!parsed) return false;
    // Each queued mutation is rebased on the previous local snapshot. The queue
    // sends saved-place operations in order, so this chains offline add -> edit
    // or add -> delete without resurrecting a pin or hiding remote changes.
    const importing = queryClient.getQueryData<SavedPlacesResponse>(queryKey)?.updatedAt === null &&
      !unsynced && loadSavedPlacesPendingMeta(userId, carId) === null;
    return persist(parsed, importing ? [] : loadSavedPlaces(userId, carId), resolved);
  }, [userId, carId, queryClient, queryKey, unsynced, persist]);

  const resolveConflicts = useCallback(async (mode: "local" | "server") => {
    if (isSavingSavedPlaces(carId)) return false;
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
    return save(next, conflicts);
  }, [userId, carId, queryKey, queryClient, save, isSavingSavedPlaces]);

  return {
    places: state.scopeKey === scopeKey ? state.places : [],
    loading: query.isPending,
    loadFailed: query.isError || query.isPaused,
    refreshing: query.isFetching,
    retryLoad: query.refetch,
    conflicts: state.scopeKey === scopeKey ? state.conflicts : [],
    importFailed: failedImport === scopeKey,
    retryImport: () => {
      lastApplied.current = "";
      setFailedImport(null);
    },
    save,
    resolveConflicts,
  };
}
