import type { CreateReceiptExpensesRequest, ExpenseCategory, ReceiptItem } from "@shared/types";
import { createEmptyDraft, validateExpenseDraft, type ExpenseDraft } from "./draft.ts";
import { kopecksToInputString, parseRublesToKopecks } from "./money.ts";

export interface ReceiptRow {
  name: string;
  amountInput: string;
  litersInput: string;
  category: ExpenseCategory;
  included: boolean;
  personal: boolean;
}

export function receiptRow(item?: ReceiptItem): ReceiptRow {
  return {
    name: item?.name ?? "",
    amountInput: item ? kopecksToInputString(item.amountKopecks) : "",
    litersInput: item?.litersMl ? String(item.litersMl / 1000) : "",
    category: item?.category ?? "other",
    included: !item || (!!item.category && !item.personal),
    personal: !!item?.personal,
  };
}

export function receiptTotals(rows: ReceiptRow[], total: number | null) {
  let included = 0;
  let excluded = 0;
  for (const row of rows) {
    const amount = parseRublesToKopecks(row.amountInput) ?? 0;
    if (row.included) included += amount;
    else excluded += amount;
  }
  return { included, excluded, difference: total === null ? null : total - included - excluded };
}

export function receiptExpenses(
  rows: ReceiptRow[],
  draft: Pick<ExpenseDraft, "date" | "odometerInput" | "source" | "isFullTank" | "missedPrevious">,
): { ok: true; body: CreateReceiptExpensesRequest } | { ok: false; error: string } {
  const items: CreateReceiptExpensesRequest["items"] = [];
  // One visit produces one mileage reading, preferably linked to the refuel.
  const readingRow = rows.find((r) => r.included && r.category === "fuel") ?? rows.find((r) => r.included);
  if (!readingRow) return { ok: false, error: "Выберите хотя бы одну покупку для машины." };

  for (const [index, row] of rows.entries()) {
    if (!row.included) continue;
    const result = validateExpenseDraft({
      ...createEmptyDraft(row.category, draft.date, draft.source),
      amountInput: row.amountInput,
      comment: row.name,
      litersInput: row.litersInput,
      isFullTank: draft.isFullTank,
      missedPrevious: draft.missedPrevious,
      odometerInput: readingRow === row ? draft.odometerInput : "",
    });
    if (!result.ok) {
      const common = result.field === "date" || result.field === "odometer";
      return { ok: false, error: common ? result.error : `Позиция ${index + 1}. ${result.error}` };
    }
    items.push(result.payload);
  }
  return { ok: true, body: { items } };
}
