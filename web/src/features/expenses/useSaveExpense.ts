import { useCallback } from "react";
import { useOfflineQueue } from "../../lib/offline-queue-context.tsx";
import { useCreateExpenseMutation, useUpdateExpenseMutation } from "../../lib/queries.ts";
import { executeSaveExpense, type SaveExpenseCommand, type SaveResult } from "./saveExpense.ts";

export { expenseAnomalySignature, type SaveExpenseCommand, type SaveResult } from "./saveExpense.ts";

export function useSaveExpense() {
  const queue = useOfflineQueue();
  const createExpense = useCreateExpenseMutation();
  const updateExpense = useUpdateExpenseMutation();

  const save = useCallback(
    (command: SaveExpenseCommand): Promise<SaveResult> =>
      executeSaveExpense(command, {
        isOnline: queue.isOnline,
        createExpense: createExpense.mutateAsync,
        updateExpense: updateExpense.mutateAsync,
        enqueueExpense: queue.enqueueExpense,
      }),
    [createExpense.mutateAsync, queue.enqueueExpense, queue.isOnline, updateExpense.mutateAsync],
  );

  return {
    save,
    isPending: createExpense.isPending || updateExpense.isPending,
  };
}
