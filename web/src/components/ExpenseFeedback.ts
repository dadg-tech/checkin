import { createContext, useCallback, useEffect, useRef, useState } from "react";
import type { Expense } from "@shared/types";
import { getCategoryMeta } from "../lib/categories.ts";
import { currentMonthIso } from "../lib/date.ts";
import { formatKopecks } from "../lib/money.ts";
import { monthlyComparison } from "../lib/monthly-norm.ts";
import { useSummaryQuery, useUploadAttachmentMutation } from "../lib/queries.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import type { ToastState } from "./ToastPill.tsx";

export const FreshExpense = createContext<number | null>(null);

export interface ReceiptUpload {
  file: File;
  idempotencyKey: string;
}

type Confirmation = ToastState & { saved?: Pick<Expense, "date" | "id"> };

interface AttachmentJob extends ReceiptUpload {
  expense: Expense;
  failed: boolean;
  confirmation: Confirmation;
}

// Saving an expense and attaching its receipt have separate outcomes. Keep the
// file only in this car's live workspace until success or explicit dismissal.
export function useExpenseFeedback(edit: (expense: Expense) => void) {
  const [toast, setToast] = useState<Confirmation | null>(null);
  const revision = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const showToast = useCallback((next: ToastState | null, duration = 2600) => {
    revision.current++;
    window.clearTimeout(timer.current);
    setToast(next);
    if (next) timer.current = window.setTimeout(() => setToast(null), duration);
  }, []);
  const [jobs, setJobs] = useState<AttachmentJob[]>([]);
  const [freshId, setFreshId] = useState<number | null>(null);
  const upload = useUploadAttachmentMutation();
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

  function remove(job: AttachmentJob) {
    setJobs((current) => current.filter((item) => item.idempotencyKey !== job.idempotencyKey));
  }

  const forgetExpense = useCallback((id: number) => {
    setJobs((current) => current.filter((item) => item.expense.id !== id));
  }, []);

  async function attach(job: AttachmentJob) {
    const startedAt = ++revision.current;
    setJobs((current) => [...current.filter((item) => item.idempotencyKey !== job.idempotencyKey), job]);
    try {
      await upload.mutateAsync({
        target: { expenseId: job.expense.id },
        file: job.file,
        idempotencyKey: job.idempotencyKey,
      });
      if (!mounted.current) return;
      remove(job);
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
  }

  function confirm(saved: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) {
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
  }

  const active = jobs.find((job) => job.failed) ?? jobs[0];
  const uploadStatus: ToastState | null = !active ? null : active.failed ? {
    message: `Расход записан. Чек не прикрепился · ${formatKopecks(active.expense.amountKopecks)}`,
    actionLabel: "Повторить",
    onAction: () => void attach({ ...active, failed: false }),
    onDismiss: () => remove(active),
  } : { message: "Расход записан. Прикрепляем чек…" };
  // Reuse the overview's refresh without blocking the success message or
  // restarting its timer. Older, backdated rows may miss the recent five.
  const month = currentMonthIso();
  const compare = toast?.saved?.date.slice(0, 7) === month;
  const summary = useSummaryQuery(month, compare);
  const comparison = compare && summary.data &&
    (!summary.isStale || summary.data.recentExpenses?.some((row) => row.id === toast?.saved?.id))
    ? monthlyComparison(summary.data) : null;
  const feedback = toast && comparison ? { ...toast, message: `${toast.message} · ${comparison}` } : toast;
  return { freshId, confirm, forgetExpense, showToast, toast: feedback ?? uploadStatus };
}
