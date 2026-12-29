import type { Expense, ExpenseCategory, RecordAuthor, UpdateExpenseRequest } from "@shared/types";

/**
 * A deleted expense can be restored by re-creating it only when nothing
 * irreversible hangs off it: attachments are deleted with the record, links
 * and refunds would lose their counterpart.
 */
export function canInstantUndoDelete(entry: Expense): boolean {
  return entry.attachmentCount === 0 && !(entry.links?.length) && !entry.refundOfExpenseId;
}

type CanChangeRecord = (author?: RecordAuthor | null) => boolean;

/**
 * Batch mode only accepts recorded expenses the current actor may change.
 * Queued expenses and service logs have no `attachmentCount` and are excluded.
 */
export function isBatchSelectable(entry: object, canChangeRecord: CanChangeRecord): entry is Expense {
  return "attachmentCount" in entry && canChangeRecord((entry as { createdBy?: RecordAuthor }).createdBy);
}

/** Selected ids that still resolve to an editable recorded expense in the visible list. */
export function selectedBatchExpenses(
  entries: readonly object[],
  selectedIds: ReadonlySet<number>,
  canChangeRecord: CanChangeRecord,
): Expense[] {
  return entries.filter((entry): entry is Expense =>
    isBatchSelectable(entry, canChangeRecord) &&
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
  return entries.length > 1 || entries.some(entry => entry.attachmentCount > 0);
}

/** A category-only edit that keeps every other stored field intact. */
export function batchRecategorizeBody(
  entry: Expense,
  category: ExpenseCategory,
  currency: string,
): UpdateExpenseRequest {
  return {
    category,
    ledgerCurrency: entry.ledgerCurrency ?? currency,
    ...(entry.subcategory !== undefined ? { subcategory: entry.subcategory } : {}),
    amountKopecks: entry.amountKopecks,
    date: entry.date,
    ...(entry.datePrecision ? { datePrecision: entry.datePrecision } : {}),
    liters: entry.liters,
    odometerKm: entry.odometerKm,
    isFullTank: entry.isFullTank,
    ...(entry.tankStatus ? { tankStatus: entry.tankStatus } : {}),
    missedPrevious: entry.missedPrevious,
    comment: entry.comment,
    source: entry.source,
  };
}
