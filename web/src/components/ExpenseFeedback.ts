import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Expense } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import {
  forgetExpenseRecovery, loadExpenseRecoveries, rememberExpenseRecovery, type ExpenseRecovery,
} from "../lib/expense-recovery.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatKopecks } from "../lib/money.ts";
import { useUploadAttachmentMutation } from "../lib/queries.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import type { ToastState } from "./ToastPill.tsx";

export const FreshExpense = createContext<number | null>(null);

export interface ReceiptUpload {
  file: File;
  idempotencyKey: string;
}

type Confirmation = ToastState & { saved?: Pick<Expense, "date" | "id"> };

function createFeedbackStore() {
  const listeners = new Set<() => void>();
  const messages: Record<"toast" | "upload" | "recovery", Confirmation | null> = { toast: null, upload: null, recovery: null };
  return {
    getSnapshot: () => messages.toast ?? messages.upload ?? messages.recovery,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(kind: keyof typeof messages, message: Confirmation | null) {
      if (messages[kind] === message) return;
      messages[kind] = message;
      listeners.forEach(listener => listener());
    },
  };
}

export type ExpenseFeedbackStore = Pick<ReturnType<typeof createFeedbackStore>, "getSnapshot" | "subscribe">;

interface AttachmentJob extends ReceiptUpload {
  expense: Expense;
  failed: boolean;
  confirmation: Confirmation;
}

// Saving an expense and attaching its receipt have separate outcomes. Keep the
// file only in this car's live workspace until success or explicit dismissal.
export function useExpenseFeedback(edit: (expense: Expense) => void) {
  const { api, userId, carId } = useCarScope();
  const { readOnly } = useGarageAccess();
  const [feedback] = useState(createFeedbackStore);
  const [recoveries, setRecoveries] = useState(() => loadExpenseRecoveries(userId, carId));
  const recoveryPicker = useRef<HTMLInputElement>(null);
  const recoveryTarget = useRef<ExpenseRecovery | null>(null);
  const checkingRecovery = useRef(false);
  const revision = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const showToast = useCallback((next: ToastState | null, duration = 2600) => {
    revision.current++;
    window.clearTimeout(timer.current);
    feedback.set("toast", next);
    if (next) timer.current = window.setTimeout(() => feedback.set("toast", null), duration);
  }, [feedback]);
  const [jobs, setJobs] = useState<AttachmentJob[]>([]);
  const [freshId, setFreshId] = useState<number | null>(null);
  const { mutateAsync: uploadAttachment } = useUploadAttachmentMutation();
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (freshId === null) return;
    const timer = window.setTimeout(() => setFreshId(null), 350);
    return () => window.clearTimeout(timer);
  }, [freshId]);

  const clearRecovery = useCallback((idempotencyKey: string) => {
    forgetExpenseRecovery(userId, carId, idempotencyKey);
    if (mounted.current) setRecoveries(current => current.filter(item => item.idempotencyKey !== idempotencyKey));
  }, [carId, userId]);

  const remove = useCallback((job: AttachmentJob) => {
    clearRecovery(job.idempotencyKey);
    if (mounted.current) setJobs(current => current.filter(item => item.idempotencyKey !== job.idempotencyKey));
  }, [clearRecovery]);

  const forgetExpense = useCallback((id: number) => {
    for (const recovery of loadExpenseRecoveries(userId, carId)) {
      if (recovery.expenseId === id) clearRecovery(recovery.idempotencyKey);
    }
    setJobs(current => current.filter(item => item.expense.id !== id));
  }, [carId, clearRecovery, userId]);

  const attach = useCallback(async (job: AttachmentJob) => {
    const startedAt = ++revision.current;
    rememberExpenseRecovery(userId, carId, { idempotencyKey: job.idempotencyKey, expenseId: job.expense.id });
    setJobs(current => [...current.filter(item => item.idempotencyKey !== job.idempotencyKey), job]);
    try {
      await uploadAttachment({
        target: { expenseId: job.expense.id },
        file: job.file,
        idempotencyKey: job.idempotencyKey,
      });
      remove(job);
      if (!mounted.current) return;
      // A late response must not replace an undo action or reopen an edited record.
      if (revision.current !== startedAt) return;
      telegramHaptic("success");
      showToast(job.confirmation, 4600);
    } catch {
      if (!mounted.current) return;
      if (revision.current === startedAt) telegramHaptic("error");
      setJobs((current) => current.map((item) => item.idempotencyKey === job.idempotencyKey
        ? { ...item, failed: true } : item));
    }
  }, [carId, remove, showToast, uploadAttachment, userId]);

  const confirm = useCallback((saved: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => {
    if (!mounted.current) return;
    if (isNew) {
      setFreshId(saved.id);
    } else {
      setJobs((current) => current.map((job) => job.expense.id === saved.id
        ? { ...job, expense: saved, confirmation: { success: true, message: "Чек прикреплён" } } : job));
    }
    const label = getCategoryMeta(saved.category).label;
    const confirmation: Confirmation = {
      success: true,
      saved: isNew ? saved : undefined,
      message: message ?? (isNew
        ? `Записано: ${label}, ${formatKopecks(saved.amountKopecks)}`
        : "Изменения сохранены"),
      ...(!message && isNew && {
        actionLabel: "Изменить",
        onAction: () => {
          showToast(null);
          edit(saved);
        },
      }),
    };
    if (receipt) {
      showToast(null);
      void attach({ ...receipt, expense: saved, failed: false, confirmation });
    } else {
      telegramHaptic("success");
      showToast(confirmation, isNew ? 4600 : 2600);
    }
  }, [attach, edit, showToast]);

  const resolveRecovery = useCallback(async (entry: ExpenseRecovery, file?: File) => {
    if (checkingRecovery.current) return;
    checkingRecovery.current = true;
    try {
      const expense = entry.expenseId === undefined
        ? await api.getExpenseByKey(entry.idempotencyKey)
        : await api.getExpense(entry.expenseId);
      if (!file) clearRecovery(entry.idempotencyKey);
      if (mounted.current) confirm(expense, true, undefined, file && { file, idempotencyKey: entry.idempotencyKey });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && error.status === 404) {
        if (entry.expenseId !== undefined) clearRecovery(entry.idempotencyKey);
        else {
          showToast({ message: t("ExpenseFeedback.expenseNotFoundYet") });
          return;
        }
      }
      showToast({ message: getErrorMessage(error) });
    } finally {
      checkingRecovery.current = false;
    }
  }, [api, clearRecovery, confirm, showToast]);

  function uploadRecoveredReceipt(file: File) {
    const entry = recoveryTarget.current;
    recoveryTarget.current = null;
    if (entry !== null && !readOnly) void resolveRecovery(entry, file);
  }

  const recovery = recoveries[0];
  const recoveryStatus = useMemo<ToastState | null>(() => {
    if (!recovery) return null;
    if (recovery.expenseId === undefined) {
      return {
        message: t("ExpenseFeedback.expenseAwaitingConfirmation"),
        actionLabel: t("ExpenseFeedback.checkExpense"),
        onAction: () => void resolveRecovery(recovery),
        onDismiss: () => clearRecovery(recovery.idempotencyKey),
      };
    }
    return {
      message: t("ExpenseFeedback.reattachReceipt"),
      actionLabel: t("ExpenseFeedback.chooseReceipt"),
      onAction: readOnly ? undefined : () => {
        recoveryTarget.current = recovery;
        recoveryPicker.current?.click();
      },
      onDismiss: () => clearRecovery(recovery.idempotencyKey),
    };
  }, [clearRecovery, readOnly, recovery, resolveRecovery]);

  const active = jobs.find((job) => job.failed) ?? jobs[0];
  const uploadStatus = useMemo<ToastState | null>(() => {
    if (!active) return null;
    if (!active.failed) return { message: "Расход записан. Прикрепляем чек…" };
    return {
      message: `Расход записан. Чек не прикрепился · ${formatKopecks(active.expense.amountKopecks)}`,
      actionLabel: "Повторить",
      onAction: () => void attach({ ...active, failed: false }),
      onDismiss: () => remove(active),
    };
  }, [active, attach, remove]);
  useLayoutEffect(() => {
    feedback.set("upload", uploadStatus);
  }, [feedback, uploadStatus]);
  useLayoutEffect(() => {
    feedback.set("recovery", recoveryStatus);
  }, [feedback, recoveryStatus]);
  return { freshId, confirm, forgetExpense, showToast, feedback, recoveryPicker, uploadRecoveredReceipt };
}
