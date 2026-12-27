import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Expense } from "@shared/types";
import { getCategoryMeta } from "../lib/categories.ts";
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
  const messages: Record<"toast" | "upload", Confirmation | null> = { toast: null, upload: null };
  return {
    getSnapshot: () => messages.toast ?? messages.upload,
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
  const [feedback] = useState(createFeedbackStore);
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
  const uploadStatus = useMemo<ToastState | null>(() => {
    if (!active) return null;
    if (!active.failed) return { message: "Расход записан. Прикрепляем чек…" };
    return {
      message: `Расход записан. Чек не прикрепился · ${formatKopecks(active.expense.amountKopecks)}`,
      actionLabel: "Повторить",
      onAction: () => void attach({ ...active, failed: false }),
      onDismiss: () => remove(active),
    };
  }, [active]);
  useLayoutEffect(() => {
    feedback.set("upload", uploadStatus);
  }, [feedback, uploadStatus]);
  return { freshId, confirm, forgetExpense, showToast, feedback };
}
