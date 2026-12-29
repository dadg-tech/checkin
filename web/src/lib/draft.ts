import { t } from "./i18n.ts";
import { regional } from "./regional.ts";
import { convertedMinor } from "./exchange.ts";
import type {
  CreateExpenseRequest,
  EntrySource,
  Expense,
  ExpenseCategory,
  ExpenseExchange,
  ExpenseTemplate,
  UpdateExpenseRequest,
} from "@shared/types";
import { isValidIsoDate, todayIso } from "./date.ts";
import {
  computeFuelAmountKopecks,
  type GallonReading,
  kopecksToInputString,
  parseLiters,
  parseOdometerKm,
  parseRublesToKopecks,
} from "./money.ts";

export interface ExpenseDraft {
  exchange?: ExpenseExchange;
  amountInput: string;
  category: ExpenseCategory;
  date: string;
  litersInput: string;
  fuelPriceInput: string | null;
  gallons?: GallonReading;
  isFullTank: boolean;
  tankStatus?: "unknown";
  missedPrevious: boolean;
  odometerInput: string;
  comment: string;
  source: EntrySource;
  /** Canonical fiscal key of a scanned receipt QR, sent only when creating that expense. */
  ofdFiscalKey?: string;
}

type DraftValidationResult =
  | { ok: true; payload: CreateExpenseRequest; updatePayload: UpdateExpenseRequest }
  | { ok: false; error: string; field: "amount" | "date" | "liters" | "fuelPrice" | "odometer" | "comment" };

export function createEmptyDraft(
  category: ExpenseCategory = "fuel",
  date: string = todayIso(),
  source: EntrySource = "manual",
): ExpenseDraft {
  return {
    amountInput: "",
    category,
    date,
    litersInput: "",
    fuelPriceInput: null,
    isFullTank: true,
    missedPrevious: false,
    odometerInput: "",
    comment: "",
    source,
  };
}

export function draftFromExpense(expense: Expense): ExpenseDraft {
  return {
    ...createEmptyDraft(expense.category, expense.date, expense.source),
    exchange: expense.exchange,
    amountInput: kopecksToInputString(expense.amountKopecks),
    isFullTank: expense.isFullTank,
    missedPrevious: expense.missedPrevious,
    litersInput: expense.liters !== null ? String(expense.liters) : "",
    odometerInput: expense.odometerKm !== null ? String(expense.odometerKm) : "",
    comment: expense.comment,
    ...(expense.ofdFiscalKey ? { ofdFiscalKey: expense.ofdFiscalKey } : {}),
  };
}

export function repeatExpense(expense: Expense, date = todayIso()): ExpenseDraft {
  return {
    ...createEmptyDraft(expense.category, date),
    amountInput: kopecksToInputString(expense.amountKopecks),
    litersInput: expense.liters === null ? "" : String(expense.liters),
    comment: expense.comment,
  };
}

export function draftFromTemplate(
  template: ExpenseTemplate,
  date: string = todayIso(),
): ExpenseDraft {
  return {
    ...createEmptyDraft(template.category, date),
    amountInput: template.amountKopecks !== null ? kopecksToInputString(template.amountKopecks) : "",
    litersInput: template.liters !== null ? String(template.liters) : "",
    comment: template.comment,
  };
}

export function expenseAmountKopecks(draft: ExpenseDraft): number | null {
  return draft.category === "fuel" && draft.fuelPriceInput
    ? computeFuelAmountKopecks(draft.fuelPriceInput, draft.litersInput, draft.gallons)
    : parseRublesToKopecks(draft.amountInput);
}

export function validateExpenseDraft(draft: ExpenseDraft, ledgerCurrency?: string): DraftValidationResult {
  const enteredPrice = draft.category === "fuel" && draft.fuelPriceInput;
  const amountKopecks = expenseAmountKopecks(draft);
  if (amountKopecks === null) {
    if (enteredPrice) {
      if (parseRublesToKopecks(enteredPrice) === null) {
        return { ok: false, error: draft.gallons ? t("draft.enterAPositivePricePerGallonWithUp") : t("draft.enterAPositivePricePerLiterWithUp"), field: "fuelPrice" };
      }
      if (parseLiters(draft.litersInput) === null) {
        return { ok: false, error: t("draft.enterTheFuelVolumeToCalculateTheTotal"), field: "liters" };
      }
      return { ok: false, error: t("draft.theCalculatedAmountMustBeBetween001", { value: ledgerCurrency ?? "RUB" }), field: "amount" };
    }
    return { ok: false, error: t("draft.enterAnAmountGreaterThanZero"), field: "amount" };
  }

  if (draft.exchange && (draft.exchange.currency === ledgerCurrency || convertedMinor(draft.exchange) !== amountKopecks)) {
    return { ok: false, error: t("draft.checkTheExchangeRate"), field: "amount" };
  }
  if (!isValidIsoDate(draft.date)) {
    return { ok: false, error: t("draft.checkTheEntryDate"), field: "date" };
  }

  let liters: number | null = null;
  if (draft.category === "fuel" && draft.litersInput.trim() !== "") {
    liters = parseLiters(draft.litersInput);
    if (liters === null) {
      return { ok: false, error: draft.gallons ? t("draft.checkTheNumberOfGallons") : t("draft.checkTheNumberOfLiters"), field: "liters" };
    }
  }

  let odometerKm: number | null = null;
  if (draft.odometerInput.trim() !== "") {
    odometerKm = parseOdometerKm(draft.odometerInput);
    if (odometerKm === null) {
      return { ok: false, error: regional.distance === "mi" ? t("draft.checkTheOdometerReadingInMiles") : t("draft.checkTheOdometerReadingInKilometers"), field: "odometer" };
    }
  }

  const comment = draft.comment.trim();
  if (comment.length > 500) {
    return { ok: false, error: t("draft.keepTheNoteWithin500Characters"), field: "comment" };
  }

  const updatePayload = {
    ...(ledgerCurrency && ledgerCurrency !== "RUB" && { ledgerCurrency }),
    ...(draft.exchange && { exchange: draft.exchange }),
    category: draft.category,
    amountKopecks,
    date: draft.date,
    liters,
    odometerKm,
    comment,
    ...(draft.category === "fuel" && {
      isFullTank: draft.isFullTank,
      ...(!draft.isFullTank && draft.tankStatus && { tankStatus: draft.tankStatus }),
      missedPrevious: draft.missedPrevious,
    }),
  } satisfies UpdateExpenseRequest;

  const payload: CreateExpenseRequest = {
    ...updatePayload,
    category: draft.category,
    amountKopecks,
    source: draft.source,
    ...(draft.ofdFiscalKey ? { ofdFiscalKey: draft.ofdFiscalKey } : {}),
  };

  return { ok: true, payload, updatePayload };
}

export function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
