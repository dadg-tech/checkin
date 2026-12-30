import type { Expense, ExpenseCategory, RecordAuthor, UpdateExpenseRequest } from "@shared/types";

/**
 * A deleted expense can be restored by re-creating it only when nothing
 * irreversible hangs off it: attachments are deleted with the record, links
 * and refunds would lose their counterpart.
 */
export function canInstantUndoDelete(entry: Expense): boolean {
  return entry.category !== "parking" && entry.attachmentCount === 0 && !(entry.links?.length) && !entry.refundOfExpenseId;
}

type CanChangeRecord = (author?: RecordAuthor | null) => boolean;

export function mayEditExpense(entry: Expense, canChangeRecord: CanChangeRecord, canWriteNonFuel: boolean, userId: number) {
  return canChangeRecord(entry.createdBy) &&
    (canWriteNonFuel || (entry.category === "fuel" && entry.createdBy?.id === userId));
}

export function volumeLossCount(entries: Expense[], category: ExpenseCategory) {
  return category === "fuel" ? 0 : entries.filter(entry => entry.liters != null).length;
}

type CanEdit = (entry: Expense) => boolean;

/**
 * Batch mode only accepts recorded expenses the current actor may change.
 * Queued expenses and service logs have no `attachmentCount` and are excluded.
 */
export function isBatchSelectable(entry: object, canEdit: CanEdit): entry is Expense {
  return "attachmentCount" in entry && canEdit(entry as Expense);
}

/** Selected ids that still resolve to an editable recorded expense in the visible list. */
export function selectedBatchExpenses(
  entries: readonly object[],
  selectedIds: ReadonlySet<number>,
  canEdit: CanEdit,
): Expense[] {
  return entries.filter((entry): entry is Expense =>
    isBatchSelectable(entry, canEdit) &&
    "id" in entry && selectedIds.has((entry as { id: number }).id));
}

export function pruneBatchSelection(
  selectedIds: ReadonlySet<number>,
  selectableIds: ReadonlySet<number>,
): Set<number> {
  const next = new Set<number>();
  for (const id of selectedIds) if (selectableIds.has(id)) next.add(id);
  return next;
}

export function batchNeedsDeleteConfirmation(entries: readonly Expense[]): boolean {
  return entries.length > 1 || entries.some(entry => !canInstantUndoDelete(entry));
}

/**
 * A category-only edit that leaves every other stored field untouched.
 * The endpoint resets ledgerCurrency when it is omitted and keeps omitted
 * fields as stored, so send only the currency needed to preserve it, the new
 * category, and an explicit volume removal when leaving the fuel category.
 */
export function batchRecategorizeBody(
  entry: Expense,
  category: ExpenseCategory,
  currency: string,
): UpdateExpenseRequest {
  return {
    ledgerCurrency: entry.ledgerCurrency ?? currency,
    category,
    ...(category !== "fuel" && entry.liters != null ? { liters: null } : {}),
  };
}
