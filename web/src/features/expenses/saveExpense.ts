import type {
  CreateExpenseRequest,
  Expense,
  ExpenseCategory,
  UpdateExpenseRequest,
} from "@shared/types";
import { ApiError, isConnectionError, isRetryableWriteError } from "../../lib/api.ts";
import {
  detectExpenseAnomalies,
  type ExpenseAnomalyWarning,
} from "../../lib/expense-anomaly-guard.ts";
import type { OfflineOperation } from "../../lib/offline-queue-model.ts";

export interface EnqueueExpenseInput {
  replacementFor?: OfflineOperation;
  id: string;
  carId: number;
  carName: string;
  body: CreateExpenseRequest;
  afterFailure?: unknown;
}

export interface SaveExpenseDeps {
  isOnline: boolean;
  createExpense: (variables: {
    body: CreateExpenseRequest;
    file?: File | null;
    idempotencyKey: string;
  }) => Promise<Expense>;
  updateExpense: (variables: {
    id: number;
    body: UpdateExpenseRequest;
  }) => Promise<Expense>;
  enqueueExpense?: (input: EnqueueExpenseInput) => Promise<OfflineOperation>;
}

export type SaveExpenseCommand =
  | {
      mode: "add";
      body: CreateExpenseRequest;
      idempotencyKey: string;
      carId: number;
      carName: string;
      file?: File | null;
      queueable?: boolean;
      replacementFor?: OfflineOperation;
      confirmedAnomalySignature?: string | null;
      skipAnomalyCheck?: boolean;
      tankVolumeLiters?: number | null;
      recentExpenses?: readonly Expense[] | null;
      beforeCreate?: () => void;
    }
  | {
      mode: "edit";
      id: number;
      body: UpdateExpenseRequest;
      anomalyCheck?: {
        category: ExpenseCategory;
        amountKopecks: number;
        date: string;
        liters?: number | null;
      };
      confirmedAnomalySignature?: string | null;
      skipAnomalyCheck?: boolean;
      tankVolumeLiters?: number | null;
      recentExpenses?: readonly Expense[] | null;
    };

export type SaveResult =
  | { kind: "saved"; expense: Expense }
  | { kind: "queued"; operation: OfflineOperation }
  | { kind: "needsConfirmation"; warnings: ExpenseAnomalyWarning[]; signature: string }
  | { kind: "offlineBlocked" }
  | { kind: "retryable"; error: unknown; queueFailed?: boolean }
  | { kind: "rejected"; error: unknown };

export function expenseAnomalySignature(
  category: ExpenseCategory,
  amountKopecks: number,
  date: string,
  liters: number | null | undefined,
): string {
  return `${category}|${amountKopecks}|${date}|${liters ?? ""}`;
}

export async function executeSaveExpense(
  command: SaveExpenseCommand,
  deps: SaveExpenseDeps,
): Promise<SaveResult> {
  const anomalyTarget =
    command.mode === "add"
      ? command.body.date
        ? {
            category: command.body.category,
            amountKopecks: command.body.amountKopecks,
            date: command.body.date,
            liters: command.body.liters ?? null,
            editingExpenseId: null,
          }
        : null
      : command.anomalyCheck
        ? {
            ...command.anomalyCheck,
            liters: command.anomalyCheck.liters ?? null,
            editingExpenseId: command.id,
          }
        : null;

  if (anomalyTarget && !command.skipAnomalyCheck) {
    const warnings = detectExpenseAnomalies({
      category: anomalyTarget.category,
      amountKopecks: anomalyTarget.amountKopecks,
      date: anomalyTarget.date,
      liters: anomalyTarget.liters,
      tankVolumeLiters: command.tankVolumeLiters,
      recentExpenses: command.recentExpenses,
      editingExpenseId: anomalyTarget.editingExpenseId,
    });
    const signature = expenseAnomalySignature(
      anomalyTarget.category,
      anomalyTarget.amountKopecks,
      anomalyTarget.date,
      anomalyTarget.liters,
    );
    if (warnings.length > 0 && command.confirmedAnomalySignature !== signature) {
      return { kind: "needsConfirmation", warnings, signature };
    }
  }

  if (command.mode === "add") {
    const offlineNow = !deps.isOnline || (typeof navigator !== "undefined" && navigator.onLine === false);
    const canQueue = (command.queueable ?? !command.file) && Boolean(deps.enqueueExpense);

    // A correction must replace its rejected queue row before any network write.
    if (offlineNow || command.replacementFor) {
      if (canQueue && deps.enqueueExpense && !command.file) {
        try {
          const operation = await deps.enqueueExpense({
            ...(command.replacementFor && { replacementFor: command.replacementFor }),
            id: command.idempotencyKey,
            carId: command.carId,
            carName: command.carName,
            body: command.body,
          });
          return { kind: "queued", operation };
        } catch (error) {
          return { kind: "rejected", error };
        }
      }
      return { kind: "offlineBlocked" };
    }

    try {
      command.beforeCreate?.();
      const expense = await deps.createExpense({
        body: command.body,
        file: command.file,
        idempotencyKey: command.idempotencyKey,
      });
      return { kind: "saved", expense };
    } catch (error) {
      const retryable = isRetryableWriteError(error);
      if (retryable && canQueue && deps.enqueueExpense) {
        try {
          const operation = await deps.enqueueExpense({
            id: command.idempotencyKey,
            carId: command.carId,
            carName: command.carName,
            body: command.body,
            afterFailure: error,
          });
          return { kind: "queued", operation };
        } catch (queueError) {
          return { kind: "retryable", error: queueError, queueFailed: true };
        }
      }
      return { kind: retryable ? "retryable" : "rejected", error };
    }
  }

  try {
    const expense = await deps.updateExpense({
      id: command.id,
      body: command.body,
    });
    return { kind: "saved", expense };
  } catch (error) {
    const retryable = error instanceof ApiError ? error.status >= 500 : isConnectionError(error);
    return { kind: retryable ? "retryable" : "rejected", error };
  }
}
