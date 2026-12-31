import type { Expense, ExpenseCategory, ExpenseTemplate, FuelCompletion } from "@shared/types";
import { createEmptyDraft, draftFromExpense, generateIdempotencyKey, type ExpenseDraft, type validateExpenseDraft } from "../../../lib/draft.ts";
import { rejectedExpense } from "../../../lib/offline-queue.ts";
import type { OfflineOperation } from "../../../lib/offline-queue-model.ts";
import type { StoredExpenseDraft } from "../../../lib/expense-drafts.ts";
import { kopecksToInputString } from "../../../lib/money.ts";
import type { RecognizedReceiptFields, ReceiptStatus } from "../ReceiptFilePicker.tsx";
import type { SplitDraft } from "../ReceiptExpensesSheet.tsx";

export type ExpensePreset = "fuel" | "wash" | "full";

export type ExpenseSheetState =
  | {
      mode: "add";
      category: ExpenseCategory;
      preset?: ExpensePreset;
      expandDetails: boolean;
      idempotencyKey: string;
      replacementFor?: OfflineOperation;
      template?: ExpenseTemplate;
      initialReceiptFile?: File;
      tripId?: number;
      inboundDraftId?: number;
      repeat?: Expense;
      resume?: {
        draft: ExpenseDraft;
        file: File | null;
        status: ReceiptStatus;
        split?: { draft: SplitDraft; open: boolean };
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

export function canCorrectExpense(operation: OfflineOperation, scope: {
  userId: number; carId: number; currency: string; canAddExpense: boolean; canWriteNonFuel: boolean;
}): boolean {
  const body = rejectedExpense(operation);
  return !!body && scope.canAddExpense && operation.userId === scope.userId && operation.carId === scope.carId &&
    (body.ledgerCurrency ?? "RUB") === scope.currency && (scope.canWriteNonFuel || body.category === "fuel");
}

export function correctionDraft(operation: OfflineOperation): PausedExpense {
  const body = rejectedExpense(operation);
  if (!body) return null;
  return {
    mode: "add", category: body.category, preset: "full", expandDetails: true,
    idempotencyKey: generateIdempotencyKey(), replacementFor: operation,
    tripId: body.tripId, inboundDraftId: body.inboundDraftId,
    resume: {
      file: null, status: { kind: "idle" }, templateId: body.templateId,
      draft: {
        ...createEmptyDraft(body.category, body.date ?? operation.date, body.source),
        amountInput: kopecksToInputString(body.amountKopecks),
        litersInput: String(body.liters ?? ""), odometerInput: String(body.odometerKm ?? ""),
        comment: body.comment ?? "", exchange: body.exchange && { ...body.exchange }, ofdFiscalKey: body.ofdFiscalKey,
        isFullTank: body.isFullTank ?? (body.tankStatus !== "unknown"),
        tankStatus: body.tankStatus === "unknown" ? "unknown" : undefined,
        missedPrevious: body.missedPrevious ?? false,
      },
    },
  };
}

export type DraftField = Extract<ReturnType<typeof validateExpenseDraft>, { ok: false }>["field"];

export const fieldIds = {
  amount: "expense-amount",
  date: "expense-date",
  liters: "expense-liters",
  fuelPrice: "expense-fuel-price",
  odometer: "expense-odometer",
  comment: "expense-comment",
} satisfies Record<DraftField, string>;

export const mobileFieldIds = {
  ...fieldIds,
  amount: "rec-amount",
  liters: "rec-liters",
  fuelPrice: "rec-price",
  date: "rec-day",
  comment: "rec-note",
};

export type AppliedReceiptField = "amount" | "date" | "liters";

const LITERS_PATTERN = /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(?:л(?:итр(?:ов|а|ы)?)?|l(?:iters?|itres?)?)\.?(?![a-zа-яё])/giu;

export function extractReceiptLiters(ocrText?: string): string | null {
  if (!ocrText) return null;
  for (const match of ocrText.matchAll(LITERS_PATTERN)) {
    const raw = match[1];
    if (!raw) continue;
    const start = match.index ?? 0;
    const lineStart = start === 0 ? 0 : ocrText.lastIndexOf("\n", start - 1) + 1;
    if (/[-−–]\s*$/.test(ocrText.slice(lineStart, start))) continue;
    const normalized = raw.replace(",", ".");
    const value = Number(normalized);
    if (!Number.isFinite(value)) continue;
    const rounded = Number(value.toFixed(2));
    if (rounded <= 0 || rounded > 500) continue;
    const decimals = normalized.split(".")[1]?.length ?? 0;
    return decimals <= 2 ? normalized : String(rounded);
  }
  return null;
}

function recognizedNeedsSplit(recognized: RecognizedReceiptFields) {
  return Boolean(recognized.items?.length || recognized.needsReview);
}

export function applyRecognizedDraft(
  current: ExpenseDraft,
  baselineAmount: string,
  baselineDate: string,
  recognized: RecognizedReceiptFields,
  baselineLiters = "",
): ExpenseDraft {
  if (current.source === "qr" && recognized.source !== "qr") {
    return current;
  }
  const needsSplit = recognizedNeedsSplit(recognized);
  const amount =
    !current.exchange && !needsSplit && !current.fuelPriceInput && current.amountInput === baselineAmount
      ? recognized.amountKopecks
      : null;
  const date = current.date === baselineDate ? recognized.date : null;
  const liters =
    !needsSplit && current.category === "fuel" && current.litersInput === baselineLiters
      ? extractReceiptLiters(recognized.ocrText)
      : null;
  const fiscalKey = recognized.source === "qr" ? recognized.ofdFiscalKey : undefined;
  if (amount === null && date === null && liters === null) {
    return fiscalKey && fiscalKey !== current.ofdFiscalKey ? { ...current, ofdFiscalKey: fiscalKey } : current;
  }
  return {
    ...current,
    amountInput: amount === null ? current.amountInput : kopecksToInputString(amount),
    date: date ?? current.date,
    litersInput: liters ?? current.litersInput,
    source: recognized.source === "qr" ? "qr" : current.source,
    ...(recognized.source === "qr" ? { ofdFiscalKey: recognized.ofdFiscalKey } : {}),
  };
}

export function detectAppliedReceiptFields(before: ExpenseDraft, after: ExpenseDraft): AppliedReceiptField[] {
  const fields: AppliedReceiptField[] = [];
  if (before.amountInput !== after.amountInput) fields.push("amount");
  if (before.date !== after.date) fields.push("date");
  if (before.litersInput !== after.litersInput) fields.push("liters");
  return fields;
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
