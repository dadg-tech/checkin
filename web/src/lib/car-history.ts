import { t } from "./i18n.ts";
import type {
  CarHistoryResponse, CarIssue, Expense, Inspection, OdometerReading, ServiceLog, TireChangeover,
} from "@shared/types";
import { getCategoryMeta } from "./categories.ts";
import { LOG_LABELS } from "./maintenance-format.ts";
import { formatKopecks, formatLiters, isMoneyRefund, signedMoneyAmount } from "./money.ts";
import { formatUsedSupplies } from "./supplies.ts";

export const historyKinds = {
  all: t("car-history.allEvents"),
  expense: t("car-history.expenses"),
  fuel: t("car-history.fuelStops"),
  work: t("car-history.repairsAndMaintenance"),
  mileage: t("car-history.withMileage"),
  issue: t("car-history.issues"),
  inspection: t("car-history.inspections"),
  tires: t("car-history.tireChange"),
};

export type HistoryFilter = {
  year: string;
  month: string;
  kind: keyof typeof historyKinds;
  search: string;
  oldestFirst: boolean;
  limit: number;
};

export type HistoryEntry = {
  key: string;
  date: string;
  title: string;
  label: string;
  km: number | null;
} & (
  | { kind: "operation"; expense?: Expense; logs: ServiceLog[] }
  | { kind: "reading"; reading: OdometerReading }
  | { kind: "issue"; issue: CarIssue }
  | { kind: "inspection"; inspection: Inspection }
  | { kind: "tires"; change: TireChangeover }
);

const sources = { manual: t("car-history.manual"), expense: t("car-history.fromExpense"), service: t("car-history.fromServiceRecord") };

export function buildHistory(data: CarHistoryResponse): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const expenses = new Map(data.expenses.map(item => [item.id, item]));
  const jobs = new Map(data.serviceLogs.map(log => [log.id, log]));
  const visits = new Map<number, ServiceLog[]>();

  // Only fold same-day work into the payment. An earlier purchase belongs
  // on its own date even when a later repair uses the purchased part.
  for (const log of data.serviceLogs) {
    if (log.expenseId !== null && expenses.get(log.expenseId)?.date === log.doneDate) {
      const group = visits.get(log.expenseId) ?? [];
      group.push(log);
      visits.set(log.expenseId, group);
    } else {
      entries.push({
        key: `log-${log.id}`, kind: "operation", logs: [log], date: log.doneDate,
        title: log.title, label: LOG_LABELS[log.kind], km: log.odometerKm,
      });
    }
  }
  for (const expense of data.expenses) {
    const logs = visits.get(expense.id) ?? [];
    const category = getCategoryMeta(expense.category).label;
    const title = logs[0]?.title || expense.comment.trim() || category;
    const label = isMoneyRefund(expense) ? t("ExpenseRow.refund")
      : logs[0] ? LOG_LABELS[logs[0].kind] : title === category ? t("car-history.expense") : category;
    entries.push({
      key: `expense-${expense.id}`, kind: "operation", expense, logs, date: expense.date,
      title: logs.length > 1 ? t("car-history.titleAndValueMore", { title: title, value: logs.length - 1 }) : title,
      label: expense.liters !== null ? `${label} · ${formatLiters(expense.liters)}` : label,
      km: expense.odometerKm ?? logs.find(log => log.odometerKm !== null)?.odometerKm ?? null,
    });
  }

  for (const reading of data.readings) {
    const { id, recordedDate: date, odometerKm: km, expenseId, serviceLogId } = reading;
    const expense = expenseId === null ? undefined : expenses.get(expenseId);
    const job = serviceLogId === null ? undefined : jobs.get(serviceLogId);
    if ((expense?.date === date && expense.odometerKm === km) ||
        (job?.doneDate === date && job.odometerKm === km)) continue;
    entries.push({
      key: `reading-${id}`, kind: "reading", reading, date, km,
      title: t("car-history.odometerReading"), label: reading.captureSource === "home_assistant" ? "Home Assistant" : sources[reading.source],
    });
  }
  for (const issue of data.issues) {
    entries.push({
      key: `issue-${issue.id}`, kind: "issue", issue, date: issue.reportedDate,
      km: issue.reportedOdometerKm, title: issue.title,
      label: issue.status === "resolved" ? t("car-history.resolvedIssue") : t("car-history.openIssue"),
    });
  }
  for (const inspection of data.inspections) {
    const failed = inspection.failedIndexes.length;
    entries.push({
      key: `inspection-${inspection.id}`, kind: "inspection", inspection, date: inspection.date,
      km: inspection.odometerKm, title: inspection.name,
      label: failed ? t("car-history.inspectionFindingsFailed", { failed: failed }) : t("car-history.inspectionWithNoFindings"),
    });
  }
  for (const change of data.changeovers) {
    entries.push({
      key: `tires-${change.id}`, kind: "tires", change, date: change.date, km: change.odometerKm,
      title: change.season === "winter" ? t("car-history.winterTiresFitted") : t("car-history.summerTiresFitted"),
      label: t("car-history.tireChange"),
    });
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date) || (b.km ?? -1) - (a.km ?? -1));
}

function matchesKind(entry: HistoryEntry, kind: HistoryFilter["kind"]) {
  switch (kind) {
    case "all": return true;
    case "mileage": return entry.km !== null;
    case "work": return entry.kind === "operation" && entry.logs.length > 0;
    case "expense": return entry.kind === "operation" && !!entry.expense;
    case "fuel": return entry.kind === "operation" && entry.expense?.category === "fuel";
    default: return entry.kind === kind;
  }
}

function normalize(text: string) {
  return text.toLowerCase().replace(/(\d)\s(?=\d{3}\b)/g, "$1");
}

function matchesSearch(entry: HistoryEntry, query: string) {
  const tokens = [entry.title, entry.label, entry.date, entry.km?.toString()];
  if (entry.kind === "operation") {
    const { expense } = entry;
    if (expense) tokens.push(expense.comment, getCategoryMeta(expense.category).label, formatKopecks(signedMoneyAmount(expense)));
    for (const log of entry.logs) {
      tokens.push(log.title, LOG_LABELS[log.kind], log.comment, log.odometerKm?.toString(), formatUsedSupplies(log.supplies));
    }
  }
  if (entry.kind === "issue") tokens.push(entry.issue.description);
  if (entry.kind === "inspection") tokens.push(...entry.inspection.items);
  return tokens.some(value => value && normalize(value).includes(query));
}

export function filterHistory(entries: HistoryEntry[], filter: HistoryFilter) {
  const query = normalize(filter.search.trim());
  const counts = Array<number>(12).fill(0);
  const items: HistoryEntry[] = [];
  let totalKopecks = 0;
  for (const entry of entries) {
    if (!matchesKind(entry, filter.kind) || (query && !matchesSearch(entry, query))) continue;
    const month = entry.date.slice(0, 7);
    const index = Number(month.slice(5)) - 1;
    counts[index] = counts[index]! + 1;
    if (filter.month && month !== filter.month) continue;
    items.push(entry);
    if (entry.kind === "operation" && entry.expense) totalKopecks += signedMoneyAmount(entry.expense);
  }
  if (filter.oldestFirst) items.reverse();
  return { items, counts, totalKopecks };
}
