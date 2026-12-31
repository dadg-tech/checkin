import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CreateExpenseRequest, EntrySource, Expense } from "@shared/types";
import { useSaveExpense } from "../features/expenses/useSaveExpense.ts";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import type { ExpenseAnomalyWarning } from "../lib/expense-anomaly-guard.ts";
import { forgetExpenseRecovery, rememberExpenseRecovery } from "../lib/expense-recovery.ts";
import { t } from "../lib/i18n.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatOdometerKm, parseLitersToMilliLiters, parseRublesToKopecks } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import {
  queryKeys, useCreateMaintenanceItemMutation, useCreateOdometerMutation,
  useParkingMutation, useSaveTripMutation, useParkingQuery,
} from "../lib/queries.ts";
import { useMobile, type MobilePage } from "./context.ts";
import { expenseKinds, type ComposeKind } from "./draft.ts";

export type ReviewField = "date" | "odometerKm" | "name" | "km" | "minutes" | "amount" | "liters" | "fuel" | "station" | "tank" | "text";
export type ReviewFields = Partial<Record<ReviewField, string>>;

interface SaveInput {
  kind: Exclude<ComposeKind, "work">;
  values: ReviewFields;
  file: File | null;
  source: EntrySource;
  tripId?: number;
  date: string;
  odometerKm?: number;
  utcOffsetMinutes: number;
  label: string;
  confirmedAnomalySignature?: string | null;
  recentExpenses?: readonly Expense[] | null;
}

type Outcome =
  | { kind?: "saved"; destination?: MobilePage; message: string }
  | { kind: "needsConfirmation"; warnings: ExpenseAnomalyWarning[]; signature: string };

interface Attempt {
  input: SaveInput;
  key: string;
  carMileage: number;
  currency: CreateExpenseRequest["ledgerCurrency"];
}

type PendingSave =
  | { phase: "replay"; attempt: Attempt }
  | { phase: "note"; outcome: Outcome; attempt?: Attempt }
  | { phase: "unconfirmed" };

export class ComposerSaveError extends Error {}

export function composeAmount(value: string | undefined): number;
export function composeAmount(value: string | undefined, optional: true): number | null;
export function composeAmount(value: string | undefined, optional = false) {
  if (optional && (!value || Number(value) === 0)) return null;
  const amount = parseRublesToKopecks(value ?? "");
  if (amount === null) throw new ComposerSaveError(t("ComposerSave.enterAnAmountUpTo100000000"));
  return amount;
}

export function useComposerSave() {
  const { canAddExpense, canWriteNonFuel } = useGarageAccess();
  const { api, key, userId, carId, currency } = useCarScope();
  const { car, expenses } = useMobile();
  const queue = useOfflineQueue();
  const queryClient = useQueryClient();
  const saveExpense = useSaveExpense();
  const createOdometer = useCreateOdometerMutation();
  const createReminder = useCreateMaintenanceItemMutation();
  const parking = useParkingQuery(carId);
  const saveParking = useParkingMutation();
  const saveTrip = useSaveTripMutation();
  const [pending, setPending] = useState<PendingSave | null>(null);
  const committed = pending?.phase === "note" ? pending.outcome : undefined;
  const replay = pending?.phase === "replay" || pending?.phase === "note" ? pending.attempt : undefined;

  async function save(input: SaveInput): Promise<Outcome> {
    // A retry uses the original request, including defaults that came from live queries.
    const attempt = replay ?? { input, key: generateIdempotencyKey(), carMileage: car.odometerKm, currency };
    const { kind, source, values, tripId, date, file, utcOffsetMinutes, label } = attempt.input;
    if (!canAddExpense) throw new ComposerSaveError(t("api.youDonTHavePermissionForThisAction"));
    if (!canWriteNonFuel && kind !== "fuel") throw new ComposerSaveError(t("R5Capture.fuelOnly"));
    const text = values.text?.trim() ?? "";
    const name = values.name?.trim() ?? "";
    const category = expenseKinds[kind];
    const enqueue = { id: attempt.key, carId, carName: car.name };
    const offline = !queue.isOnline || navigator.onLine === false;
    const saveNote = !category && Boolean(text || file);
    const queued = () => ({ message: t("ComposerSave.savedOnThisDeviceItWillSyncWhen") });

    function retainPrimaryOnFailure(error: unknown) {
      const ambiguous = isRetryableWriteError(error);
      setPending(ambiguous ? { phase: "replay", attempt } : null);
      return ambiguous;
    }

    async function saveUnkeyed(write: () => Promise<unknown>) {
      try {
        await write();
      } catch (error) {
        if (!isRetryableWriteError(error)) throw error;
        setPending({ phase: "unconfirmed" });
        throw new ComposerSaveError(t("ComposerSave.couldNotConfirmTheSaveCheckWhetherThe"));
      }
    }

    if (committed && !saveNote) return committed;
    if (offline && (file || (!category && kind !== "odometer") || saveNote)) {
      throw new ComposerSaveError(file ? t("ComposerSave.connectToTheInternetToSaveTheAttachment") :
        t("ComposerSave.connectToTheInternetToSaveThisEntry"));
    }
    if (saveNote && Array.from(text).length > 2000) {
      throw new ComposerSaveError(t("ComposerSave.noteTextCanContainUpTo2000"));
    }

    if (category) {
      const amountKopecks = composeAmount(values.amount);
      const fuel = category === "fuel" ? values.fuel?.trim() : undefined;
      const station = category === "fuel" ? values.station?.trim() : undefined;
      const metadata = [fuel, station].filter((value): value is string => Boolean(value));
      const comment = [...metadata.filter((value) => !text.toLocaleLowerCase().includes(value.toLocaleLowerCase())), text]
        .filter(Boolean).join(" · ");
      const milliliters = category === "fuel" && values.liters ? parseLitersToMilliLiters(values.liters) : null;
      if (category === "fuel" && values.liters && milliliters === null) {
        throw new ComposerSaveError(t("ComposerSave.enterAVolumeFrom0001To9"));
      }
      if (Array.from(comment).length > 500) {
        throw new ComposerSaveError(t("ComposerSave.anExpenseCommentCanContainUpTo500"));
      }
      const tank = values.tank ?? "unknown";
      const body: CreateExpenseRequest = {
        category, ledgerCurrency: attempt.currency, date, amountKopecks, comment, odometerKm: attempt.input.odometerKm,
        liters: milliliters !== null ? milliliters / 1000 : undefined,
        source: file ? "photo" : source, tripId,
        ...(category === "fuel" && {
          isFullTank: tank === "full",
          ...(tank === "unknown" && { tankStatus: "unknown" as const }),
        }),
      };
      const result = await saveExpense.save({
        mode: "add",
        body,
        file,
        idempotencyKey: attempt.key,
        carId,
        carName: car.name,
        queueable: !file,
        confirmedAnomalySignature: input.confirmedAnomalySignature,
        skipAnomalyCheck: Boolean(replay),
        tankVolumeLiters: car.fuelStats.tankVolumeLiters,
        recentExpenses: input.recentExpenses,
        beforeCreate: file ? () => rememberExpenseRecovery(userId, carId, { idempotencyKey: attempt.key }) : undefined,
      });
      if (file && (result.kind === "saved" || result.kind === "rejected")) {
        forgetExpenseRecovery(userId, carId, attempt.key);
      }
      switch (result.kind) {
        case "needsConfirmation":
          return { kind: "needsConfirmation", warnings: result.warnings, signature: result.signature };
        case "saved":
          setPending(null);
          expenses.handleExpenseSaved(result.expense, true);
          return { kind: "saved", message: "" };
        case "queued":
          setPending(null);
          return queued();
        case "offlineBlocked":
          throw new ComposerSaveError(t("ComposerSave.connectToTheInternetToSaveTheAttachment"));
        case "retryable":
          setPending({ phase: "replay", attempt });
          throw result.error;
        case "rejected":
          setPending(null);
          throw result.error;
      }
    }

    let result: Extract<Outcome, { kind?: "saved" }> = committed && committed.kind !== "needsConfirmation"
      ? committed
      : { destination: "garage",
          message: kind === "issue" ? t("ComposerSave.issueAdded") : t("ComposerSave.noteSaved") };
    if (!committed) {
      switch (kind) {
        case "odometer": {
          const odometerKm = Number(values.km);
          const body = { odometerKm, recordedDate: date };
          if (offline) {
            await queue.enqueueOdometer({ ...enqueue, body });
            return queued();
          }
          try {
            await createOdometer.mutateAsync({ body, idempotencyKey: attempt.key });
          } catch (error) {
            if (!retainPrimaryOnFailure(error) || saveNote) throw error;
            await queue.enqueueOdometer({ ...enqueue, body, afterFailure: error });
            return queued();
          }
          result = { destination: "garage", message: `${label} · ${formatOdometerKm(odometerKm)}` };
          break;
        }
        case "park": {
          const latest = await parking.refetch();
          if (latest.isError) throw latest.error;
          if (latest.data?.active) {
            throw new ComposerSaveError(t("ComposerSave.parkingIsAlreadyActiveEndItOnThe"));
          }
          await saveUnkeyed(() => saveParking.mutateAsync({ kind: "start", body: { spotNote: name, durationMinutes: values.minutes ? Number(values.minutes) : null } }));
          result = { destination: "garage", message: t("ComposerSave.parkingStarted") };
          break;
        }
        case "trip": {
          const odometerKm = values.km ? Number(values.km) : attempt.carMileage;
          const budgetKopecks = composeAmount(values.amount);
          try {
            await saveTrip.mutateAsync({ idempotencyKey: attempt.key, body: { name, odometerKm, budgetKopecks, utcOffsetMinutes } });
          } catch (error) {
            retainPrimaryOnFailure(error);
            throw error;
          }
          result = { destination: "road", message: t("ComposerSave.tripStarted") };
          break;
        }
        case "reminder": {
          const dueOdometerKm = attempt.carMileage + Number(values.km);
          if (dueOdometerKm > 9_999_999) throw new ComposerSaveError(t("ComposerSave.theTaskSDueMileageCannotExceed9"));
          await saveUnkeyed(() => createReminder.mutateAsync({ kind: "service", title: name, dueOdometerKm, notes: Array.from(text).length <= 500 ? text : undefined }));
          result = { destination: "service", message: t("ComposerSave.taskAddedToThePlan") };
          break;
        }
      }
    }
    if (saveNote) {
      try {
        await api.createCarNote({ kind: kind === "issue" ? "issue" : "note", text: text || file?.name || "" }, attempt.key, file);
      } catch (error) {
        if (kind === "note" || kind === "issue") {
          retainPrimaryOnFailure(error);
          throw error;
        }
        setPending({ phase: "note", outcome: result, attempt: isRetryableWriteError(error) ? attempt : undefined });
        throw new ComposerSaveError(`${result.message}. ${t("ComposerSave.couldNotSaveTheAccompanyingNote")} ${getErrorMessage(error)}`);
      }
      void queryClient.invalidateQueries({ queryKey: key(queryKeys.mobileRecords) });
    }
    return result;
  }

  return { save, activeParking: parking.data?.active, pending, replay };
}
