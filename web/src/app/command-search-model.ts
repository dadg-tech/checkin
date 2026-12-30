import type { CarNote, Expense, InstalledPart, MaintenanceItem, ServiceLog } from "@shared/types";
import { getCategoryMeta } from "../lib/categories.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";

export const SEARCH_DEBOUNCE_MS = 200;
export const SEARCH_MIN_QUERY_LENGTH = 2;
export const SEARCH_SERVER_LIMIT = 15;

export type SearchSectionId = "recent" | "actions" | "expenses" | "service" | "maintenance" | "partsNotes";

export const SEARCH_SECTION_ORDER: readonly SearchSectionId[] = [
  "recent",
  "actions",
  "expenses",
  "service",
  "maintenance",
  "partsNotes",
];

export interface ActionSearchItem {
  id: string;
  name: string;
  icon: string;
  keywords?: string;
  run: () => void;
}

export type UnifiedSearchResult =
  | { kind: "action"; id: string; section: "actions" | "recent"; action: ActionSearchItem }
  | { kind: "expense"; id: string; section: "expenses"; expense: Expense }
  | { kind: "serviceLog"; id: string; section: "service"; serviceLog: ServiceLog }
  | { kind: "maintenance"; id: string; section: "maintenance"; item: MaintenanceItem }
  | { kind: "part"; id: string; section: "partsNotes"; part: InstalledPart }
  | { kind: "note"; id: string; section: "partsNotes"; note: CarNote };

export interface SearchResultSection {
  id: SearchSectionId;
  items: UnifiedSearchResult[];
}

export interface CommandSearchInput {
  query: string;
  actions: ActionSearchItem[];
  recentActionIds?: readonly string[];
  expenses: Expense[];
  serviceLogs: ServiceLog[];
  maintenance: MaintenanceItem[];
  parts: InstalledPart[];
  notes: CarNote[];
  /** Expenses and service logs already matched by GET /search; keep them verbatim. */
  serverMatched?: boolean;
}

export interface CommandSearchModel {
  query: string;
  term: string;
  sections: SearchResultSection[];
  flat: UnifiedSearchResult[];
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLocaleLowerCase().replaceAll("ё", "е");
}

function normalizeSearchText(value: string | number | null | undefined): string {
  return value == null ? "" : String(value).toLocaleLowerCase().replaceAll("ё", "е");
}

function matchesTerm(term: string, values: readonly (string | number | null | undefined)[]): boolean {
  return values.some((value) => normalizeSearchText(value).includes(term));
}

export function shouldLoadSearchCollections(query: string): boolean {
  return normalizeSearchQuery(query).length >= SEARCH_MIN_QUERY_LENGTH;
}

export function shouldRunServerSearch(query: string, isOnline: boolean): boolean {
  return isOnline && shouldLoadSearchCollections(query);
}

export const shouldQueryServer = shouldRunServerSearch;

export function moveSearchIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  const safe = Math.min(Math.max(current, 0), total - 1);
  return (safe + delta + total) % total;
}

export function filterSearchActions(actions: readonly ActionSearchItem[], term: string): ActionSearchItem[] {
  if (!term) return [...actions];
  return actions.filter((action) => matchesTerm(term, [action.name, action.keywords]));
}

export function expenseSearchText(expense: Expense): (string | number | null | undefined)[] {
  const amount = expense.amountKopecks / 100;
  return [
    getCategoryMeta(expense.category).label,
    expense.category,
    expense.subcategory,
    expense.comment,
    expense.refundReason,
    expense.date,
    amount,
    expense.amountKopecks,
    expense.odometerKm,
    ...(expense.lineItems?.map((item) => item.name) ?? []),
  ];
}

export function serviceLogSearchText(log: ServiceLog): (string | number | null | undefined)[] {
  return [
    LOG_LABELS[log.kind],
    log.kind,
    log.title,
    log.comment,
    log.doneDate,
    log.odometerKm,
    log.amountKopecks == null ? null : log.amountKopecks / 100,
    log.amountKopecks,
    ...(log.supplies?.map((supply) => supply.name) ?? []),
  ];
}

export function maintenanceSearchText(item: MaintenanceItem): (string | number | null | undefined)[] {
  return [
    item.title,
    item.notes,
    item.kind,
    item.status,
    item.dueDate,
    item.estimatedDueDate,
    item.dueOdometerKm,
    item.expectedAmountKopecks == null ? null : item.expectedAmountKopecks / 100,
  ];
}

export function partSearchText(part: InstalledPart): (string | number | null | undefined)[] {
  return [
    part.name,
    part.manufacturer,
    part.sku,
    part.zone,
    part.side,
    part.axle,
    part.doneDate,
    part.purchaseUrl,
  ];
}

export function noteSearchText(note: CarNote): (string | number | null | undefined)[] {
  return [note.text, note.fileName, note.kind];
}

export function buildCommandSearchModel(input: CommandSearchInput): CommandSearchModel {
  const term = normalizeSearchQuery(input.query);
  if (!term) {
    const choices = new Map(input.actions.map(action => [action.id, action]));
    const recent: UnifiedSearchResult[] = [];
    for (const id of input.recentActionIds ?? []) {
      const action = choices.get(id);
      if (!action) continue;
      recent.push({ kind: "action", id: "action:" + id, section: "recent", action });
      choices.delete(id);
    }
    const actions = [...choices.values()].map<UnifiedSearchResult>(action => ({
      kind: "action", id: "action:" + action.id, section: "actions", action,
    }));
    const sections: SearchResultSection[] = [];
    if (recent.length) sections.push({ id: "recent", items: recent });
    if (actions.length) sections.push({ id: "actions", items: actions });
    return {
      query: input.query,
      term,
      sections,
      flat: [...recent, ...actions],
    };
  }

  const sections: SearchResultSection[] = [];
  const push = (id: SearchSectionId, items: UnifiedSearchResult[]) => {
    if (items.length) sections.push({ id, items });
  };

  push("actions", filterSearchActions(input.actions, term).map((action) => ({
    kind: "action",
    id: "action:" + action.id,
    section: "actions",
    action,
  })));

  const expenses = input.serverMatched
    ? input.expenses
    : input.expenses.filter((expense) => matchesTerm(term, expenseSearchText(expense)));
  push("expenses", expenses.map((expense) => ({
    kind: "expense",
    id: `expense:${expense.id}`,
    section: "expenses",
    expense,
  })));

  const serviceLogs = input.serverMatched
    ? input.serviceLogs
    : input.serviceLogs.filter((log) => matchesTerm(term, serviceLogSearchText(log)));
  push("service", serviceLogs.map((serviceLog) => ({
    kind: "serviceLog",
    id: `service-log:${serviceLog.id}`,
    section: "service",
    serviceLog,
  })));

  push("maintenance", input.maintenance
    .filter((item) => matchesTerm(term, maintenanceSearchText(item)))
    .map((item) => ({
      kind: "maintenance",
      id: `maintenance:${item.id}`,
      section: "maintenance",
      item,
    })));

  push("partsNotes", [
    ...input.parts
      .filter((part) => matchesTerm(term, partSearchText(part)))
      .map<UnifiedSearchResult>((part) => ({
        kind: "part",
        id: `part:${part.id}`,
        section: "partsNotes",
        part,
      })),
    ...input.notes
      .filter((note) => matchesTerm(term, noteSearchText(note)))
      .map<UnifiedSearchResult>((note) => ({
        kind: "note",
        id: `note:${note.id}`,
        section: "partsNotes",
        note,
      })),
  ]);

  return {
    query: input.query,
    term,
    sections,
    flat: sections.flatMap((section) => section.items),
  };
}
