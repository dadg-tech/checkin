import type { AgreedEstimate, CarIssue, InstalledPart, MaintenanceItem, ServiceMapLog, Supply, VisitRevision, WorkOrderLine } from "@shared/types";
import { estimateInputLines } from "./estimate.ts";
import { discOperation, suggestOperation } from "./operations.ts";
import { partPositionKey } from "./parts.ts";
import { parseOrder, suggestPart, suggestWork, suggestZone } from "./work-order.ts";

interface Suggestions {
  estimate?: Pick<AgreedEstimate, "maintenanceItemId" | "issueId"> | null;
  items: readonly Pick<MaintenanceItem, "id" | "title">[];
  issues: readonly Pick<CarIssue, "id" | "title">[];
  history?: readonly InstalledPart[];
}

export function retainVisitDecisions(previous: VisitRevision, text: string): VisitRevision["decisions"] {
  const indexLines = (value: string) => {
    const byText = new Map<string, number[]>();
    estimateInputLines(value).forEach((line, index) => {
      const key = line.trim();
      const positions = byText.get(key) ?? [];
      positions.push(index + 1);
      byText.set(key, positions);
    });
    return byText;
  };
  const before = indexLines(previous.text);
  const after = indexLines(text);
  const lines = estimateInputLines(previous.text);
  return previous.decisions.flatMap(decision => {
    const key = lines[decision.line - 1]?.trim() ?? "";
    const previousPositions = before.get(key);
    const positions = after.get(key);
    if (!positions || positions.length !== previousPositions?.length) return [];
    const line = positions[previousPositions.indexOf(decision.line)];
    return line === undefined ? [] : [{ ...decision, line }];
  });
}

// With line decisions present, compare only approved work. Keeping the raw
// line text preserves parsed quantities and prices; totals are dropped so the
// comparison recomputes the approved subtotal instead of using the full quote.
// A zero total keeps an all-deferred revision distinct from a missing estimate.
export function approvedEstimateBaseline(revision?: VisitRevision, fallbackText = ""): string {
  if (!revision) return fallbackText;
  const { text, decisions } = revision;
  if (!decisions?.length) return text;
  const approved = new Set(decisions.filter(decision => decision.status === "approved").map(decision => decision.line));
  const lines = estimateInputLines(text).filter((_, index) => approved.has(index + 1)).map(line => line.trim());
  return lines.join("\n") || "Total 0";
}

// Keep only actual charges in the service book. Discounts and printed totals
// remain available in the comparison, never as additional work or a payment.
export function visitWorksFromText(text: string, paid: number, { estimate, items, issues, history }: Suggestions) {
  const rows = parseOrder(text).rows.filter(row => row.amountKopecks > 0);
  const priced = rows.reduce((sum, row) => sum + row.amountKopecks, 0) <= paid;
  const works: WorkOrderLine[] = [];
  const parts = [];
  for (const row of rows) {
    const part = history && suggestPart(row, history);
    if (part) {
      parts.push({ ...part, amountKopecks: row.amountKopecks, purchaseUrl: "" });
    } else {
      const zone = suggestZone(row.name);
      works.push({ title: row.name, amountKopecks: priced ? row.amountKopecks : null, zones: zone && [zone] });
    }
  }
  const labor = works.filter(work => /^(?:замена|ремонт|установка|монтаж)\s/iu.test(work.title));
  for (const part of parts) {
    const matches = labor.filter(work => !part.zone || work.zones?.includes(part.zone));
    // Sharing a zone doesn't establish that a separate part belongs in
    // the price of a disc pair or a coolant replacement.
    const candidate = matches.length === 1 ? matches[0] : undefined;
    const code = candidate && suggestOperation(candidate.title);
    const target = discOperation(code) || code === "coolant" ? undefined : candidate;
    // Unknown zones must be chosen in the form before submission.
    const zone = part.zone ?? target?.zones?.[0] ?? "";
    const installation = { ...part, zone } as NonNullable<WorkOrderLine["parts"]>[number];
    if (target && !target.parts?.some(p => partPositionKey(p) === partPositionKey(installation))) {
      target.parts = [...target.parts ?? [], installation];
      if (target.amountKopecks != null) target.amountKopecks += part.amountKopecks;
    } else {
      works.push({
        title: "Установка · " + part.name, amountKopecks: priced ? part.amountKopecks : null,
        parts: [installation], zones: part.zone && [part.zone],
      });
    }
  }

  const item = items.find(entry => entry.id === estimate?.maintenanceItemId);
  const issue = issues.find(entry => entry.id === estimate?.issueId);
  const link = item ?? issue;
  if (!works.length) works.push({ title: link?.title ?? "" });
  if (link) {
    const matched = works.filter(work => suggestWork(work.title, [link]) === link.id);
    const target = works.length === 1 ? works[0] : matched.length === 1 ? matched[0] : undefined;
    if (target && item) target.maintenanceItemId = item.id;
    if (target && issue) target.issueId = issue.id;
  }
  return works;
}

// The bot has already recorded labor and moved the deadlines. Suggest only
// additions where the job is unambiguous, preserving its original identity.
export function supplementWorks(logs: Pick<ServiceMapLog, "id" | "title">[], suggestions: WorkOrderLine[]): WorkOrderLine[] {
  return logs.map(({ id, title }) => {
    const additions = logs.length === 1 ? suggestions : suggestions.filter(work => suggestWork(work.title, logs) === id);
    const parts = additions.flatMap(work => work.parts ?? []);
    const line: WorkOrderLine = { serviceLogId: id, title };
    if (parts.length) line.parts = parts;
    const issue = additions.find(work => work.issueId);
    if (issue) line.issueId = issue.issueId;
    return line;
  });
}

// Each work may consume the same lot. The maximum available in this row
// excludes units already assigned to every other work in this visit.
export function stockForWork(stock: Supply[], works: WorkOrderLine[], index: number): Supply[] {
  const reserved = new Map<number, number>();
  works.forEach((work, i) => {
    if (i === index) return;
    for (const use of work.supplies ?? []) {
      reserved.set(use.supplyId, (reserved.get(use.supplyId) ?? 0) + use.quantity);
    }
  });
  return stock.map(lot => ({ ...lot, quantity: Math.max(0, lot.quantity - (reserved.get(lot.id) ?? 0)) }));
}
