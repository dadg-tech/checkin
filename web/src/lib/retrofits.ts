import type { Expense, RetrofitItem, RetrofitProject } from "@shared/types";
import { t } from "./i18n.ts";
import { signedMoneyAmount } from "./money.ts";

export const retrofitStatuses = {
  planned: t("retrofits.planned"),
  in_progress: t("retrofits.inProgress"),
  completed: t("retrofits.completed"),
} as const;

// Plans and completed steps never represent a payment.
export function retrofitTotals(
  items: Pick<RetrofitItem, "plannedKopecks" | "done">[],
  expenses: Pick<Expense, "amountKopecks" | "isRefund" | "refundOfExpenseId">[],
  budget: number | null,
) {
  // The journal accepts larger amounts than the plan editor. Never show a rounded total.
  const sum = expenses.reduce((total, e) => total + signedMoneyAmount(e), 0);
  const spent = Number.isSafeInteger(sum) ? sum : null;
  const remaining = budget === null || spent === null ? null : budget - spent;
  return {
    spent,
    remaining: Number.isSafeInteger(remaining) ? remaining : null,
    planned: items.reduce((sum, line) => sum + (line.plannedKopecks ?? 0), 0),
    unpriced: items.filter(line => line.plannedKopecks === null).length,
    done: items.filter(line => line.done).length,
  };
}

export function changeRetrofitStep(project: RetrofitProject, index: number, done: boolean) {
  const { title, version, status, budgetKopecks, notes, items, expenses } = project;
  return {
    title, version, status, budgetKopecks, notes,
    items: items.map((item, i) => i === index ? { ...item, done } : item),
    expenseIds: expenses.map(expense => expense.id),
  };
}
