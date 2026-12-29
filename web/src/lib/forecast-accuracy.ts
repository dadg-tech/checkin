import type { Expense } from "@shared/types";
import { z } from "zod";
import { daysBetweenIsoDates, isValidIsoDate, shiftMonth } from "./date.ts";

export const budgetSnapshotPrefix = "checkin:budget-snapshot:";
export const budgetSnapshotLimit = 12;

type BudgetScope = { userId: number; carId: number; currency: string };
const day = z.string().refine(isValidIsoDate);
const periodSchema = z.object({
  from: day,
  until: day,
  expectedKopecks: z.int().nonnegative(),
  coverage: z.object({
    maintenanceIds: z.array(z.int().positive()),
    templateIds: z.array(z.int().positive()),
    seasonalTires: z.boolean(),
  }).optional(),
}).refine(({ from, until }) => {
  const days = daysBetweenIsoDates(from, until);
  return days != null && days >= 0 && days < 31;
});
const snapshotSchema = z.object({
  savedAt: z.int().positive().max(8.64e15),
  periods: z.array(periodSchema).min(1).max(12),
});
type BudgetPeriod = z.infer<typeof periodSchema>;
const shelf = (scope: BudgetScope) => `${budgetSnapshotPrefix}${scope.userId}:${scope.carId}:${scope.currency}:`;
type BudgetSnapshot = z.infer<typeof snapshotSchema> & { id: string };

function storageKeys(storage: Storage, prefix: string) {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i))
    .filter((key): key is string => key != null && key.startsWith(prefix));
}

function readSnapshots(storage: Storage, scope: BudgetScope): BudgetSnapshot[] {
  return storageKeys(storage, shelf(scope)).flatMap(key => {
    try {
      const parsed = snapshotSchema.safeParse(JSON.parse(storage.getItem(key) ?? "null"));
      return parsed.success ? [{ id: key.slice(shelf(scope).length), ...parsed.data }] : [];
    } catch {
      return [];
    }
  }).sort((a, b) => b.savedAt - a.savedAt || b.id.localeCompare(a.id));
}

export function loadBudgetSnapshots(scope: BudgetScope) {
  try {
    return readSnapshots(window.localStorage, scope).slice(0, budgetSnapshotLimit);
  } catch {
    return [];
  }
}

export function saveBudgetSnapshot(scope: BudgetScope, periods: BudgetPeriod[]) {
  const snapshot = snapshotSchema.parse({ savedAt: Date.now(), periods });
  const id = crypto.randomUUID();
  const storage = window.localStorage;
  storage.setItem(shelf(scope) + id, JSON.stringify(snapshot));
  for (const old of readSnapshots(storage, scope).slice(budgetSnapshotLimit)) {
    storage.removeItem(shelf(scope) + old.id);
  }
  return id;
}

export function removeBudgetSnapshot(scope: BudgetScope, id: string) {
  window.localStorage.removeItem(shelf(scope) + id);
}

export function clearBudgetSnapshotsForUser(userId: number) {
  try {
    const storage = window.localStorage;
    for (const key of storageKeys(storage, `${budgetSnapshotPrefix}${userId}:`)) storage.removeItem(key);
  } catch {
    // Storage may be disabled.
  }
}

export function budgetPeriodMonths({ from, until }: BudgetPeriod) {
  const months: string[] = [];
  for (let month = from.slice(0, 7); month <= until.slice(0, 7); month = shiftMonth(month, 1)) {
    months.push(month);
  }
  return months;
}

type LedgerEntry = Pick<Expense, "date" | "datePrecision" | "ledgerCurrency" | "amountKopecks" | "isRefund" | "refundOfExpenseId" |
  "category" | "budgetMaintenanceId" | "budgetTemplateId">;
type LedgerMonth = { loadedOn: string; items: readonly LedgerEntry[] };

export function compareBudgetPeriod(
  period: BudgetPeriod, today: string, currency: string, ledger: ReadonlyMap<string, LedgerMonth>,
) {
  if (period.until >= today) return { status: "open" } as const;
  let actual = 0;
  let excluded = 0;
  const { coverage } = period;
  for (const month of budgetPeriodMonths(period)) {
    const data = ledger.get(month);
    if (!data || data.loadedOn <= period.until) return { status: "unavailable" } as const;
    const endOfMonth = new Date(Date.parse(shiftMonth(month, 1) + "-01") - 86_400_000).toISOString().slice(0, 10);
    for (const entry of data.items) {
      if (entry.date.slice(0, 7) !== month) continue;
      if (entry.datePrecision !== "month" && (entry.date < period.from || entry.date > period.until)) continue;
      const covered = !coverage ||
        (entry.budgetMaintenanceId != null && coverage.maintenanceIds.includes(entry.budgetMaintenanceId)) ||
        (entry.budgetTemplateId != null && coverage.templateIds.includes(entry.budgetTemplateId)) ||
        (entry.budgetMaintenanceId == null && entry.budgetTemplateId == null &&
          (entry.category === "fuel" || entry.category === "wash" || entry.category === "parking" ||
            (entry.category === "tires" && coverage.seasonalTires)));
      const comparable = (entry.ledgerCurrency ?? "RUB") === currency &&
        (entry.datePrecision !== "month" || (period.from <= month + "-01" && period.until >= endOfMonth));
      if (!comparable && covered) return { status: "incomparable" } as const;
      if (!comparable) continue;
      const amount = (entry.isRefund || entry.refundOfExpenseId ? -1 : 1) * entry.amountKopecks;
      if (covered) actual += amount;
      else excluded += amount;
    }
  }
  return { status: "compared", actual, variance: actual - period.expectedKopecks, ...(coverage && { excluded }) } as const;
}
