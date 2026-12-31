import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CreateExpenseRequest, CreateOdometerRequest, SavedPlace, ServiceZone, SessionResponse } from "@shared/types";
import { isCurrentBrowserAccount } from "./browser-account.ts";
import { carKey } from "./car-scope.ts";
import { todayIso } from "./date.ts";
import { queryKeys } from "./queries/keys.ts";
import { clearSavedPlacesPending, hasPendingSavedPlaces, hasUnresolvedSavedPlaceConflicts } from "./saved-places.ts";
import {
  classifyQueueError,
  createOfflineQueueStorage,
  OfflineQueueEngine,
  queueFailureMessage,
  sendOfflineOperation,
} from "./offline-queue.ts";
import {
  kindForCategory,
  nextPendingDueAt,
  queueCounts,
  retryDelay,
  type OfflineOperation,
  type OfflineQueueCounts,
  type OfflineQueuePayload,
} from "./offline-queue-model.ts";

const QUEUE_CHANNEL = "checkin-offline-queue";
const LAST_SYNCED_VISIBLE_MS = 20_000;

interface EnqueueBase {
  id: string;
  carId: number;
  carName: string;
  afterFailure?: unknown;
}

export interface OfflineQueueContextValue {
  operations: OfflineOperation[];
  counts: OfflineQueueCounts;
  hasUnsent: () => Promise<boolean>;
  syncing: boolean;
  activeSeqs: ReadonlySet<number>;
  isOnline: boolean;
  lastSyncedAt: number | null;
  syncNow: (force?: boolean) => Promise<void>;
  retryOperation: (seq: number, id: string) => Promise<void>;
  removeOperation: (seq: number, id: string) => Promise<boolean>;
  enqueueExpense: (input: EnqueueBase & { body: CreateExpenseRequest; replacementFor?: OfflineOperation }) => Promise<OfflineOperation>;
  enqueueOdometer: (input: EnqueueBase & { body: CreateOdometerRequest }) => Promise<OfflineOperation>;
  enqueueSymptom: (input: EnqueueBase & {
    note: string;
    date: string;
    odometerKm: number | null;
    zones: ServiceZone[];
  }) => Promise<OfflineOperation>;
  isSavingSavedPlaces: (carId: number) => boolean;
  enqueueSavedPlaces: (
    input: EnqueueBase & { places: SavedPlace[]; basePlaces?: SavedPlace[]; revision: number },
    onPersisted: () => void,
  ) => Promise<boolean>;
  reload: () => Promise<void>;
}

const OfflineQueueContext = createContext<OfflineQueueContextValue | null>(null);

export function useOfflineQueue(): OfflineQueueContextValue {
  const context = useContext(OfflineQueueContext);
  if (!context) throw new Error("OfflineQueueProvider is required");
  return context;
}

type NavigatorLocks = {
  request: <T>(name: string, callback: () => Promise<T>) => Promise<T>;
};

function withQueueLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined"
    ? (navigator as Navigator & { locks?: NavigatorLocks }).locks
    : undefined;
  return locks && typeof locks.request === "function" ? locks.request(QUEUE_CHANNEL, task) : task();
}

export function OfflineQueueProvider({
  userId,
  isOnline,
  canSync = isOnline,
  children,
}: {
  userId: number;
  isOnline: boolean;
  canSync?: boolean;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const storage = useMemo(() => createOfflineQueueStorage(), []);
  const [operations, setOperations] = useState<OfflineOperation[]>([]);
  const [activeSeqs, setActiveSeqs] = useState<ReadonlySet<number>>(new Set());
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const savingSavedPlaces = useRef(new Set<number>());
  const mounted = useRef(false);
  const canSyncRef = useRef(canSync);
  canSyncRef.current = canSync;

  const broadcast = useCallback(() => {
    try {
      channelRef.current?.postMessage({ type: "changed", userId });
    } catch {
      // A closed channel or restricted environment must not break the queue.
    }
  }, [userId]);

  const engine = useMemo(() => new OfflineQueueEngine({
    storage,
    userId,
    send: sendOfflineOperation,
    canSend: () => mounted.current && isCurrentBrowserAccount(userId),
    onSynced: (operation) => {
      setLastSyncedAt(Date.now());
      void queryClient.invalidateQueries({ queryKey: carKey(userId, operation.carId) });
    },
    onChange: (list) => {
      setOperations(list);
      broadcast();
    },
    onActiveChange: (active) => setActiveSeqs(new Set(active)),
  }), [storage, userId, queryClient, broadcast]);

  const reload = useCallback(async () => {
    try {
      setOperations(await engine.list());
    } catch {
      setOperations([]);
    }
  }, [engine]);

  const runDrain = useCallback(async (force = false) => {
    if (!canSyncRef.current) return;
    try {
      await withQueueLock(() => engine.drain({ force }));
    } catch {
      // Individual send errors are persisted on the operation.
    }
  }, [engine]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setOperations([]);
    setActiveSeqs(new Set());
    const load = async () => {
      try {
        await engine.pruneSynced();
        const list = await engine.list();
        if (!cancelled) setOperations(list);
      } catch {
        if (!cancelled) setOperations([]);
      }
    };
    void load().then(() => {
      if (!cancelled && canSyncRef.current) void runDrain(false);
    });
    const onVisible = () => {
      if (document.hidden) return;
      void load();
      if (canSyncRef.current) void runDrain(false);
    };
    const onPageShow = () => {
      void load();
      if (canSyncRef.current) void runDrain(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [engine, runDrain]);

  useEffect(() => {
    if (!canSync) return;
    let cancelled = false;
    void engine.requeueUnauthorized().catch(() => undefined).then(() => {
      if (!cancelled) void runDrain(true);
    });
    return () => {
      cancelled = true;
    };
  }, [canSync, engine, runDrain]);

  useEffect(() => {
    // A blocked drain leaves the operation due, so another timer would fire at once.
    if (!canSync || !isCurrentBrowserAccount(userId)) return;
    const earliest = nextPendingDueAt(operations);
    if (earliest === null) return;
    const delay = Math.max(0, earliest - Date.now());
    const timer = window.setTimeout(() => {
      void runDrain(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [operations, canSync, runDrain, userId]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(QUEUE_CHANNEL);
    channelRef.current = channel;
    channel.onmessage = (event) => {
      const data = event.data as { type?: string; userId?: number } | null;
      if (!data || data.type !== "changed" || data.userId !== userId) return;
      void reload();
    };
    return () => {
      if (channelRef.current === channel) channelRef.current = null;
      channel.close();
    };
  }, [reload, userId]);

  useEffect(() => {
    if (lastSyncedAt === null) return;
    const timer = window.setTimeout(() => setLastSyncedAt(null), LAST_SYNCED_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [lastSyncedAt]);

  const enqueuePayload = useCallback(async (input: EnqueueBase & {
    date: string;
    payload: OfflineQueuePayload;
    replacementFor?: OfflineOperation;
  }, onPersisted?: () => void): Promise<OfflineOperation> => {
    let retryOptions: { attempts?: number; nextAttemptAt?: number; lastError?: string } = {};
    if (input.afterFailure !== undefined) {
      const failure = classifyQueueError(input.afterFailure);
      retryOptions = {
        attempts: 1,
        nextAttemptAt: Date.now() + retryDelay(1, Math.random),
        lastError: failure.message,
      };
    }
    const enqueue = () => engine.enqueue({
      replacementFor: input.replacementFor,
      id: input.id,
      carId: input.carId,
      carName: input.carName,
      date: input.date,
      payload: input.payload,
      ...retryOptions,
    }, onPersisted);
    const operation = await (input.replacementFor ? withQueueLock(enqueue) : enqueue());
    if (canSyncRef.current) void runDrain(false);
    return operation;
  }, [engine, runDrain]);

  const enqueueExpense = useCallback((input: EnqueueBase & { body: CreateExpenseRequest; replacementFor?: OfflineOperation }) => {
    const date = input.body.date ?? todayIso();
    const body = { ...input.body, date };
    const payload: OfflineQueuePayload = kindForCategory(body.category) === "fuel"
      ? { kind: "fuel", body }
      : { kind: "expense", body };
    return enqueuePayload({ ...input, date, payload });
  }, [enqueuePayload]);

  const enqueueOdometer = useCallback((input: EnqueueBase & { body: CreateOdometerRequest }) => {
    const date = input.body.recordedDate ?? todayIso();
    const body = { ...input.body, recordedDate: date };
    return enqueuePayload({
      ...input,
      date,
      payload: { kind: "odometer", body },
    });
  }, [enqueuePayload]);

  const enqueueSymptom = useCallback((input: EnqueueBase & {
    note: string;
    date: string;
    odometerKm: number | null;
    zones: ServiceZone[];
  }) => {
    const odometerKm = input.odometerKm && input.odometerKm > 0 ? input.odometerKm : null;
    return enqueuePayload({
      ...input,
      date: input.date,
      payload: {
        kind: "symptom",
        note: input.note.trim(),
        date: input.date,
        odometerKm,
        zones: input.zones,
      },
    });
  }, [enqueuePayload]);

  const isSavingSavedPlaces = useCallback((carId: number) => savingSavedPlaces.current.has(carId), []);
  const enqueueSavedPlaces = useCallback(async (
    input: EnqueueBase & { places: SavedPlace[]; basePlaces?: SavedPlace[]; revision: number },
    onPersisted: () => void,
  ) => {
    const { carId } = input;
    if (isSavingSavedPlaces(carId)) return false;
    savingSavedPlaces.current.add(carId);
    try {
      await enqueuePayload({
        ...input,
        date: todayIso(),
        payload: {
          kind: "savedPlaces",
          places: input.places,
          ...(input.basePlaces !== undefined ? { basePlaces: input.basePlaces } : {}),
          revision: input.revision,
        },
      }, () => {
        const session = queryClient.getQueryData<SessionResponse>(queryKeys.session);
        if (!session || session.user?.id === userId) onPersisted();
      });
      return true;
    } catch {
      return false;
    } finally {
      savingSavedPlaces.current.delete(carId);
    }
  }, [enqueuePayload, isSavingSavedPlaces, queryClient, userId]);

  const retryOperation = useCallback(async (seq: number, id: string) => {
    await engine.retry(seq, id);
  }, [engine]);

  const removeOperation = useCallback(async (seq: number, id: string) => {
    const operation = await withQueueLock(async () => {
      const item = (await engine.list()).find(candidate => candidate.seq === seq && candidate.id === id);
      return item && await engine.remove(seq, id) ? item : undefined;
    });
    if (operation?.payload.kind === "savedPlaces") {
      clearSavedPlacesPending(userId, operation.carId, operation.payload.revision);
      void queryClient.invalidateQueries({ queryKey: carKey(userId, operation.carId) });
    }
    return Boolean(operation);
  }, [engine, queryClient, userId]);

  const syncNow = useCallback((force = false) => runDrain(force), [runDrain]);

  const counts = useMemo(() => queueCounts(operations), [operations]);
  // Keep the raw server detail on disk so changing language also updates older failures.
  const localized = useMemo(() => operations.map(operation => operation.state.status === "failed"
    ? { ...operation, state: { ...operation.state, message: queueFailureMessage(operation.state) } }
    : operation), [operations]);
  const value = useMemo<OfflineQueueContextValue>(() => ({
    operations: localized,
    counts,
    hasUnsent: async () => {
      if (savingSavedPlaces.current.size || typeof indexedDB === "undefined" ||
          hasPendingSavedPlaces() || hasUnresolvedSavedPlaceConflicts()) return true;
      return (await engine.list()).some(operation => operation.state.status !== "synced");
    },
    syncing: activeSeqs.size > 0,
    activeSeqs,
    isOnline,
    lastSyncedAt,
    syncNow,
    retryOperation,
    removeOperation,
    enqueueExpense,
    enqueueOdometer,
    enqueueSymptom,
    isSavingSavedPlaces,
    enqueueSavedPlaces,
    reload,
  }), [
    engine, localized, counts, activeSeqs, isOnline, lastSyncedAt, syncNow, retryOperation, removeOperation,
    enqueueExpense, enqueueOdometer, enqueueSymptom, isSavingSavedPlaces, enqueueSavedPlaces, reload,
  ]);

  return <OfflineQueueContext.Provider value={value}>{children}</OfflineQueueContext.Provider>;
}
