import type { InsurancePolicy, MaintenanceItem } from "@shared/types";
import { daysBetweenIsoDates, isValidIsoDate } from "../lib/date.ts";

export function deadlineTermStart(end: string | null | undefined, intervalMonths?: number | null) {
  if (!end || !isValidIsoDate(end)) return null;
  const months = intervalMonths && Number.isInteger(intervalMonths) && intervalMonths > 0 ? intervalMonths : 12;
  const date = new Date(end);
  const day = date.getUTCDate();
  // Find the target month's last day first, so 31 March minus one month stays in February.
  date.setUTCMonth(date.getUTCMonth() - months + 1, 0);
  if (!Number.isFinite(date.getTime())) return null;
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export function deadlineProgress(start: string | null | undefined, end: string | null | undefined, today: string) {
  const from = start ?? deadlineTermStart(end);
  if (!from || !end) return null;
  const term = daysBetweenIsoDates(from, end);
  const elapsed = daysBetweenIsoDates(from, today);
  if (term === null || term <= 0 || elapsed === null) return null;
  return Math.min(1, Math.max(0, elapsed / term));
}

export function currentOsago(policies: readonly InsurancePolicy[] | undefined, today: string) {
  let latest: InsurancePolicy | undefined;
  for (const policy of policies ?? []) {
    if (policy.kind !== "osago" || policy.startDate > today) continue;
    if (!latest || policy.endDate > latest.endDate) latest = policy;
  }
  return latest;
}

export function nextOsago(policies: readonly InsurancePolicy[] | undefined, today: string) {
  let next: InsurancePolicy | undefined;
  for (const policy of policies ?? []) {
    if (policy.kind !== "osago" || policy.startDate <= today) continue;
    if (!next || policy.startDate < next.startDate) next = policy;
  }
  return next;
}

export function documentOsagoCoverage(policies: readonly InsurancePolicy[] | undefined, legacyExpiry: string | null | undefined, today: string) {
  const current = currentOsago(policies, today);
  const upcoming = nextOsago(policies, today);
  const endDate = current?.endDate ?? legacyExpiry;
  return {
    endDate,
    primary: current ?? (endDate && endDate >= today ? undefined : upcoming),
    afterGap: upcoming && (!endDate || endDate < today) ? upcoming : undefined,
  };
}

/** Recognises a plan document that belongs to one of the two shortcut cards. */
export function documentKind(title: string): "osago" | "license" | null {
  if (/осаго|osago/iu.test(title)) return "osago";
  if (/водительск|^\s*права(?:\s|$)|driver['’]?s?\s+licen[cs]e|driving\s+licen[cs]e/iu.test(title)) return "license";
  return null;
}

/** The latest expiry wins, so a renewed document replaces the previous one. */
export function plannedDocument(kind: "osago" | "license", items: readonly MaintenanceItem[]) {
  let latest: MaintenanceItem | undefined;
  for (const item of items) {
    if (!item.dueDate || documentKind(item.title) !== kind) continue;
    if (!latest?.dueDate || item.dueDate > latest.dueDate) latest = item;
  }
  return latest;
}
