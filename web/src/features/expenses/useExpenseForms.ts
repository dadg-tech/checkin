import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { Expense, ExpenseCategory, ExpenseTemplate, FuelCompletion } from "@shared/types";
import type { ExpensePreset, ExpenseSheetState, PausedExpense } from "./ExpenseSheet.tsx";
import { useExpenseFeedback, type ReceiptUpload } from "../../components/ExpenseFeedback.ts";
import { getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { t } from "../../lib/i18n.ts";
import { todayIso } from "../../lib/date.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import type { useExpenseJournal } from "./useExpenseJournal.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { expenseRestoreRequest } from "../../lib/expense-restore.ts";
import { formatKopecks } from "../../lib/money.ts";
import { useCreateExpenseMutation, useDeleteExpenseMutation } from "../../lib/queries.ts";
import { voiceRecordsWord } from "../../lib/voice.ts";
import type { OfflineOperation } from "../../lib/offline-queue-model.ts";
import { canCorrectExpense, correctionDraft } from "./sheet/expenseSheetHelpers.ts";

export interface ExpenseSheetControls {
  expenseSheet: ExpenseSheetState | null;
  setExpenseSheet: Dispatch<SetStateAction<ExpenseSheetState | null>>;
  sheetOpenerRef: RefObject<HTMLElement | null>;
  rememberSheetOpener: (opener?: Element | null) => void;
  handleCloseSheets: () => void;
  setQueueOpen: (open: boolean) => void;
}

// Closing the form can retain a receipt in memory, never in persistent storage.
export function useSessionDrafts() {
  return useState(() => new Map<string, NonNullable<PausedExpense>>());
}

export function useExpenseForms(
  sheets: ExpenseSheetControls, journal: ReturnType<typeof useExpenseJournal>,
  [drafts, setDrafts]: ReturnType<typeof useSessionDrafts>,
) {
  const { canAddExpense, canWriteNonFuel } = useGarageAccess();
  const { userId, carId, currency } = useCarScope();
  const { expenseSheet, setExpenseSheet, sheetOpenerRef, rememberSheetOpener, handleCloseSheets, setQueueOpen } = sheets;
  const { month, setMonth, openTemplates, linkedExpenseId, setLinkedExpenseId, linkedExpenseQuery } = journal;
  const receiptPicker = useRef<HTMLInputElement>(null);
  const repairAction = useCallback((operation: OfflineOperation) => {
    if (!canCorrectExpense(operation, { userId, carId, currency, canAddExpense, canWriteNonFuel })) return null;
    return () => {
      const correction = correctionDraft(operation);
      if (!correction) return;
      setQueueOpen(false);
      setExpenseSheet(correction);
    };
  }, [userId, carId, currency, canAddExpense, canWriteNonFuel, setQueueOpen, setExpenseSheet]);
  const draftKey = `${userId}:${carId}:${currency}`;
  const pausedExpense = drafts.get(draftKey) ?? null;
  const setPausedExpense = useCallback((expense: PausedExpense) => {
    setDrafts(current => {
      if ((current.get(draftKey) ?? null) === expense) return current;
      const next = new Map(current);
      if (expense) next.set(draftKey, expense);
      else next.delete(draftKey);
      return next;
    });
  }, [setDrafts, draftKey]);
  const [pendingQuickTemplateId, setPendingQuickTemplateId] = useState<number | null>(null);
  const { mutateAsync: createExpense } = useCreateExpenseMutation();
  const { mutateAsync: deleteExpense } = useDeleteExpenseMutation();
  const quickSaveInFlight = useRef(false);
  const quickToastSeq = useRef(0);

  const handleOpenAddExpense = useCallback(
    (
      category: ExpenseCategory = "fuel",
      expandDetails = false,
      template?: ExpenseTemplate,
      initialReceiptFile?: File,
      preset: ExpensePreset = "full",
      tripId?: number,
    ) => {
      if (!canAddExpense || (!canWriteNonFuel && (category !== "fuel" || template || initialReceiptFile))) return;
      rememberSheetOpener();
      // iOS needs the mounted input to receive focus inside the tap.
      flushSync(() => {
        handleCloseSheets();
        setExpenseSheet({
          mode: "add",
          category: template ? template.category : category,
          preset: template ? "full" : preset,
          expandDetails,
          idempotencyKey: generateIdempotencyKey(),
          template,
          initialReceiptFile,
          tripId,
        });
      });
    },
    [handleCloseSheets, canAddExpense, canWriteNonFuel, rememberSheetOpener, setExpenseSheet],
  );

  const handleSelectTemplate = useCallback(
    (template: ExpenseTemplate) => {
      handleOpenAddExpense(template.category, false, template);
    },
    [handleOpenAddExpense],
  );

  const handleOpenTemplatesSheet = useCallback((opener?: HTMLButtonElement) => {
    if (!canWriteNonFuel) return;
    rememberSheetOpener(opener);
    handleCloseSheets();
    openTemplates();
  }, [canWriteNonFuel, handleCloseSheets, openTemplates, rememberSheetOpener]);

  const handleOpenEditExpense = useCallback((expense: Expense | FuelCompletion, fuelHeading?: HTMLElement) => {
    rememberSheetOpener(fuelHeading);
    flushSync(() => {
      handleCloseSheets();
      setExpenseSheet(fuelHeading && "missing" in expense
        ? { mode: "edit", expense, fuelMonth: month }
        : { mode: "edit", expense });
    });
  }, [handleCloseSheets, rememberSheetOpener, month, setExpenseSheet]);

  const { confirm, freshId, forgetExpense, showToast, feedback, recovery } = useExpenseFeedback(handleOpenEditExpense);

  const quickSaveAttempt = useRef<{ signature: string; key: string } | null>(null);

  const handleQuickTemplateTap = useCallback(
    async (template: ExpenseTemplate) => {
      if (!canWriteNonFuel || pendingQuickTemplateId !== null || quickSaveInFlight.current) return;
      const amountKopecks = template.amountKopecks;
      if (amountKopecks == null || amountKopecks <= 0) {
        handleSelectTemplate(template);
        return;
      }
      const date = todayIso();
      const comment = template.comment || template.name;
      const signature = JSON.stringify([carId, currency, template.id, date, amountKopecks, template.category, template.liters ?? null, comment]);
      const idempotencyKey =
        quickSaveAttempt.current?.signature === signature
          ? quickSaveAttempt.current.key
          : generateIdempotencyKey();
      quickSaveAttempt.current = { signature, key: idempotencyKey };
      quickSaveInFlight.current = true;
      setPendingQuickTemplateId(template.id);
      try {
        const saved = await createExpense({
          body: {
            ledgerCurrency: currency,
            category: template.category,
            amountKopecks,
            date,
            liters: template.liters,
            comment,
            templateId: template.id,
            source: "manual",
          },
          idempotencyKey,
        });
        quickSaveAttempt.current = null;
        setMonth(saved.date.slice(0, 7));
        const toastSeq = ++quickToastSeq.current;
        showToast({
          success: true,
          message: `${template.name} · ${formatKopecks(saved.amountKopecks)}`,
          actionLabel: t("useExpenseForms.undo"),
          onAction: () => {
            showToast(null);
            void deleteExpense(saved.id)
              .then(() => {
                if (quickToastSeq.current === toastSeq) {
                  showToast({ message: t("useExpenseForms.entryUndone") });
                }
              })
              .catch((err) => {
                if (quickToastSeq.current === toastSeq) {
                  showToast({ message: getErrorMessage(err) }, 3600);
                }
              });
          },
        }, 6000);
      } catch (err) {
        showToast({ message: getErrorMessage(err) }, 3600);
      } finally {
        quickSaveInFlight.current = false;
        setPendingQuickTemplateId(null);
      }
    },
    [
      carId, currency, createExpense, deleteExpense, handleSelectTemplate,
      pendingQuickTemplateId, canWriteNonFuel, setMonth, showToast,
    ],
  );

  useEffect(() => {
    if (linkedExpenseId === null) {
      return;
    }
    if (linkedExpenseQuery.data) {
      const expense = linkedExpenseQuery.data;
      setLinkedExpenseId(null);
      setMonth(expense.date.slice(0, 7));
      setExpenseSheet({ mode: "edit", expense });
    } else if (linkedExpenseQuery.isError) {
      setLinkedExpenseId(null);
      showToast({ message: getErrorMessage(linkedExpenseQuery.error) });
    }
  }, [linkedExpenseId, linkedExpenseQuery.data, linkedExpenseQuery.error, linkedExpenseQuery.isError, showToast, setLinkedExpenseId, setMonth, setExpenseSheet]);

  const editedFuelMonth = expenseSheet?.mode === "edit" ? expenseSheet.fuelMonth : undefined;
  const handleExpenseSaved = useCallback((saved: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => {
    setExpenseSheet(null);
    if (editedFuelMonth) {
      sheetOpenerRef.current?.scrollIntoView({ block: "start" });
    } else {
      setMonth(saved.date.slice(0, 7));
    }
    confirm(saved, isNew, message, receipt);
  }, [confirm, editedFuelMonth, setExpenseSheet, setMonth, sheetOpenerRef]);

  const handleVoiceSaved = useCallback((items: Expense[], totalKopecks: number) => {
    const first = items[0];
    if (!first) return;
    setMonth(first.date.slice(0, 7));
    confirm(first, true, `${t("useExpenseForms.saved")} ${items.length} ${voiceRecordsWord(items.length)} · ${formatKopecks(totalKopecks)}`);
  }, [confirm, setMonth]);

  const handleExpenseDeleted = useCallback(
    (deleted: Expense, canUndo = true) => {
      forgetExpense(deleted.id);
      setExpenseSheet(null);
      if (!canUndo) {
        showToast({ message: t("useExpenseForms.entryDeleted") }, 4000);
        return;
      }
      showToast(
        {
          message: t("useExpenseForms.entryDeleted"),
          actionLabel: t("useExpenseForms.undo"),
          onAction: () => {
            showToast(null);
            void createExpense({
              body: expenseRestoreRequest(deleted, currency),
              idempotencyKey: generateIdempotencyKey(),
            })
              .then(() => {
                showToast({ message: t("useExpenseForms.entryRestored") });
              })
              .catch((err) => {
                showToast({ message: getErrorMessage(err) }, 3600);
              });
          },
        },
        6000,
      );
    },
    [currency, createExpense, forgetExpense, showToast, setExpenseSheet],
  );

  return useMemo(() => ({
    pausedExpense, setPausedExpense, receiptPicker, recovery, freshId, feedback, showToast,
    pendingQuickTemplateId, handleOpenAddExpense, handleOpenEditExpense, handleSelectTemplate,
    handleOpenTemplatesSheet, handleQuickTemplateTap, handleExpenseSaved, handleVoiceSaved,
    handleExpenseDeleted, repairAction,
  }), [
    pausedExpense, setPausedExpense, recovery, freshId, feedback, showToast,
    pendingQuickTemplateId, handleOpenAddExpense, handleOpenEditExpense, handleSelectTemplate,
    handleOpenTemplatesSheet, handleQuickTemplateTap, handleExpenseSaved, handleVoiceSaved,
    handleExpenseDeleted, repairAction,
  ]);
}

export type ExpenseForms = ReturnType<typeof useExpenseForms>;
