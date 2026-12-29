import type { Expense } from "@shared/types";
import { kopecksToInputString } from "../lib/money.ts";

export function findLastFuelExpense(recent: readonly Expense[], currency: string): Expense | undefined {
  return recent.find(expense =>
    !expense.isRefund &&
    !expense.refundOfExpenseId &&
    expense.category === "fuel" &&
    expense.amountKopecks > 0 &&
    (expense.ledgerCurrency ?? currency) === currency);
}

export interface FuelRepeatPrefill {
  amountInput: string;
  litersInput: string;
  comment: string;
  pricePerLiterKopecks: number | null;
}

/** Prefill a repeated refuel, keeping the station/comment and showing the last unit price. */
export function fuelRepeatPrefill(expense: Expense): FuelRepeatPrefill {
  const liters = expense.liters !== null && expense.liters > 0 ? expense.liters : null;
  return {
    amountInput: kopecksToInputString(expense.amountKopecks),
    litersInput: liters === null ? "" : String(liters),
    comment: expense.comment,
    pricePerLiterKopecks: liters === null ? null : Math.round(expense.amountKopecks / liters),
  };
}
