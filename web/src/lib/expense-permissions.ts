import type { ExpenseCategory, RecordAuthor } from "@shared/types";

export function mayEditExpense(
  entry: { category: ExpenseCategory; createdBy?: RecordAuthor | null },
  canChangeRecord: (author?: RecordAuthor | null) => boolean,
  fuelOnly: boolean,
  userId: number,
) {
  return fuelOnly
    ? entry.category === "fuel" && entry.createdBy?.id === userId
    : canChangeRecord(entry.createdBy);
}
