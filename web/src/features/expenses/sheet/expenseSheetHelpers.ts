import type { Expense, ExpenseCategory, ExpenseTemplate, FuelCompletion } from "@shared/types";
import { draftFromExpense, type ExpenseDraft, type validateExpenseDraft } from "../../../lib/draft.ts";
import type { StoredExpenseDraft } from "../../../lib/expense-drafts.ts";
import { kopecksToInputString } from "../../../lib/money.ts";
import { needsReceiptSplit, type RecognizedReceiptFields, type ReceiptStatus } from "../../../components/ReceiptFilePicker.tsx";
import type { SplitDraft } from "../../../components/ReceiptExpensesSheet.tsx";

export type ExpensePreset = "fuel" | "wash" | "full";

export type ExpenseSheetState =
  | {
      mode: "add";
      category: ExpenseCategory;
      preset?: ExpensePreset;
      expandDetails: boolean;
      idempotencyKey: string;
      template?: ExpenseTemplate;
      initialReceiptFile?: File;
      tripId?: number;
      repeat?: Expense;
      onSaved?: (expense: Expense) => void;
      resume?: {
        draft: ExpenseDraft;
        file: File | null;
        status: ReceiptStatus;
        split?: SplitDraft;
        retryError?: string;
        stored?: StoredExpenseDraft;
        templateId?: number | null;
      };
    }
  | {
      mode: "edit";
      expense: Expense;
      fuelMonth?: never;
    }
  | {
      mode: "edit";
      expense: FuelCompletion;
      fuelMonth: string;
    };

export type PausedExpense = Extract<ExpenseSheetState, { mode: "add" }> | null;

export type DraftField = Extract<ReturnType<typeof validateExpenseDraft>, { ok: false }>["field"];

export const fieldIds = {
  amount: "expense-amount",
  date: "expense-date",
  liters: "expense-liters",
  fuelPrice: "expense-fuel-price",
  odometer: "expense-odometer",
  comment: "expense-comment",
} satisfies Record<DraftField, string>;

export function applyRecognizedDraft(
  current: ExpenseDraft,
  baselineAmount: string,
  baselineDate: string,
  recognized: RecognizedReceiptFields,
): ExpenseDraft {
  if (current.source === "qr" && recognized.source !== "qr") {
    return current;
  }
  const amount =
    !current.exchange && !needsReceiptSplit(recognized) && !current.fuelPriceInput && current.amountInput === baselineAmount
      ? recognized.amountKopecks
      : null;
  const date = current.date === baselineDate ? recognized.date : null;
  const fiscalKey = recognized.source === "qr" ? recognized.ofdFiscalKey : undefined;
  if (amount === null && date === null) {
    return fiscalKey && fiscalKey !== current.ofdFiscalKey ? { ...current, ofdFiscalKey: fiscalKey } : current;
  }
  return {
    ...current,
    amountInput: amount === null ? current.amountInput : kopecksToInputString(amount),
    date: date ?? current.date,
    source: recognized.source === "qr" ? "qr" : current.source,
    ...(recognized.source === "qr" ? { ofdFiscalKey: recognized.ofdFiscalKey } : {}),
  };
}

export function matchesExpense(draft: ExpenseDraft, expense: Expense) {
  const original = draftFromExpense(expense);
  return (Object.keys(original) as (keyof ExpenseDraft)[]).every(key => draft[key] === original[key]);
}

export function anomalySignature(
  category: ExpenseCategory,
  amountKopecks: number,
  date: string,
  liters: number | null,
) {
  return `${category}|${amountKopecks}|${date}|${liters ?? ""}`;
}
