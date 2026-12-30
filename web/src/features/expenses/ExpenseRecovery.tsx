import "../../styles/records.css";
import "../../styles/secondary.css";
import { useCallback, useLayoutEffect, useRef } from "react";
import { ApiError, getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { t } from "../../lib/i18n.ts";
import type { ExpenseForms } from "./useExpenseForms.ts";

export default function ExpenseRecovery({
  entry, confirm, clearRecovery, setRecoveryToast, showToast,
}: NonNullable<ExpenseForms["recovery"]>) {
  const { api } = useCarScope();
  const { readOnly } = useGarageAccess();
  const picker = useRef<HTMLInputElement>(null);
  const checking = useRef(false);
  const mounted = useRef(false);
  const { idempotencyKey, expenseId } = entry;

  const resolve = useCallback(async (file?: File) => {
    if (checking.current) return;
    checking.current = true;
    try {
      const expense = expenseId === undefined
        ? await api.getExpenseByKey(idempotencyKey)
        : await api.getExpense(expenseId);
      if (!file) clearRecovery(idempotencyKey);
      if (mounted.current) confirm(expense, true, undefined, file && { file, idempotencyKey });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && error.status === 404) {
        if (expenseId === undefined) {
          showToast({ message: t("ExpenseFeedback.expenseNotFoundYet") });
          return;
        }
        clearRecovery(idempotencyKey);
      }
      showToast({ message: getErrorMessage(error) });
    } finally {
      checking.current = false;
    }
  }, [api, clearRecovery, confirm, expenseId, idempotencyKey, showToast]);

  useLayoutEffect(() => {
    mounted.current = true;
    const onDismiss = () => clearRecovery(idempotencyKey);
    setRecoveryToast(expenseId === undefined ? {
      message: t("ExpenseFeedback.expenseAwaitingConfirmation"),
      actionLabel: t("ExpenseFeedback.checkExpense"),
      onAction: () => void resolve(),
      onDismiss,
    } : {
      message: t("ExpenseFeedback.reattachReceipt"),
      actionLabel: t("ExpenseFeedback.chooseReceipt"),
      onAction: readOnly ? undefined : () => picker.current?.click(),
      onDismiss,
    });
    return () => {
      mounted.current = false;
      setRecoveryToast(null);
    };
  }, [clearRecovery, expenseId, idempotencyKey, readOnly, resolve, setRecoveryToast]);

  if (readOnly || expenseId === undefined) return null;
  return <input hidden ref={picker} type="file" accept="image/jpeg,image/png,image/webp,application/pdf"
    onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file) void resolve(file);
    }} />;
}
