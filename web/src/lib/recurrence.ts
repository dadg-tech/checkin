import type { CarIssue, ServiceLog, ServiceZone, Warranty } from "@shared/types";

import { daysBetweenIsoDates } from "./date.ts";

export const RECURRENCE_WINDOW_DAYS = 365;

export interface RecurrenceMatch {
  logId: number;
  title: string;
  doneDate: string;
  daysAgo: number;
  odometerKm: number | null;
  distanceSinceKm: number | null;
  amountKopecks: number | null;
  matchedBy: "zone" | "subject" | "both";
  activeWarranty?: Pick<Warranty, "title" | "endDate" | "endKm">;
}

export interface RecurrenceInput {
  subject: string;
  zones?: readonly ServiceZone[];
  date: string;
  odometerKm?: number | null;
  today?: string;
  currentOdometerKm?: number | null;
  windowDays?: number;
}

export type RecurrenceLog = Pick<ServiceLog, "id" | "kind" | "title" | "doneDate" | "odometerKm" | "amountKopecks" | "issueId" | "expenseId"> & {
  zones?: readonly ServiceZone[];
};

// Keep the normalization and matching rules in sync with server/internal/domain/recurrence.go.
const timingBeltPhrase = /(?:реме?н[а-я]*\s+грм|грм\s+реме?н[а-я]*)/;
const stopPrefixes = "замен ремонт диагност стук шум работ провер пробл симптом обслужив chang replac repair diagnost nois knock inspect servic".split(" ");
const domainStems = (
  "подвеск стойк стоек амортизатор рычаг шаров тормоз суппорт колодк колодок диск рулев рейк реек генератор стартер турбин помп термостат радиатор антифриз масл сцеплен акпп форсунк форсунок катушк катушек свеч ступиц подшипник глушител кондиционер печк " +
  "suspension strut shock bushing brake caliper rotor disc steering alternator starter turbo pump thermostat radiator coolant clutch gearbox injector coil sparkplug bearing muffler"
).split(" ");
const aliases: Record<string, string> = { стоек: "стойк", колодок: "колодк", реек: "рейк", форсунок: "форсунк", катушек: "катушк" };

function normalizeSubject(text: string) {
  const words = new Map<string, boolean>();
  const lower = text.toLowerCase().replaceAll("ё", "е");
  if (timingBeltPhrase.test(lower)) words.set("ремень_грм", true);
  for (const word of lower.match(/[a-zа-я]+/g) ?? []) {
    if (stopPrefixes.some((prefix) => word.startsWith(prefix))) continue;
    const stem = domainStems.find((prefix) => word.startsWith(prefix));
    if (stem) words.set(aliases[stem] ?? stem, true);
    else if (word.length >= 4) words.set(word, false);
  }
  return words;
}

type Subject = ReturnType<typeof normalizeSubject>;

function overlaps(left: Subject, right: Subject) {
  let overlap = 0;
  for (const [word, strong] of left) {
    if (!right.has(word)) continue;
    overlap += 1;
    if (strong || overlap >= 2) return true;
  }
  return false;
}

function activeWarranty(input: RecurrenceInput, log: RecurrenceLog, warranties: readonly Warranty[]) {
  const today = input.today || input.date;
  for (const warranty of warranties) {
    if (warranty.expired || warranty.startDate > today || warranty.endDate < today ||
      (warranty.endKm != null && input.currentOdometerKm != null && input.currentOdometerKm >= warranty.endKm)) continue;
    if (("serviceLogId" in warranty && warranty.serviceLogId === log.id) ||
      ("expenseId" in warranty && warranty.expenseId === log.expenseId)) {
      return { title: warranty.title, endDate: warranty.endDate, endKm: warranty.endKm };
    }
  }
  return undefined;
}

const strength = { both: 3, subject: 2, zone: 1 };

export function findRecurrences(
  input: RecurrenceInput, logs: readonly RecurrenceLog[], issues: readonly CarIssue[] = [], warranties: readonly Warranty[] = [],
): RecurrenceMatch[] {
  const windowDays = input.windowDays && input.windowDays > 0 ? input.windowDays : RECURRENCE_WINDOW_DAYS;
  const byIssue = new Map<number, CarIssue>();
  const byLog = new Map<number, CarIssue>();
  for (const issue of issues) {
    if (issue.status !== "resolved") continue;
    byIssue.set(issue.id, issue);
    if (issue.resolvedLogId != null) byLog.set(issue.resolvedLogId, issue);
  }
  const subject = normalizeSubject(input.subject);
  const matches: RecurrenceMatch[] = [];
  for (const log of logs) {
    if (log.kind !== "repair" && log.kind !== "service") continue;
    const daysAgo = daysBetweenIsoDates(log.doneDate, input.date);
    if (daysAgo === null || daysAgo < 0 || daysAgo > windowDays) continue;
    const issue = byLog.get(log.id) ?? (log.issueId == null ? undefined : byIssue.get(log.issueId));
    const title = normalizeSubject(log.title);
    const issueTitle = normalizeSubject(issue?.title ?? "");
    const subjectMatch = overlaps(subject, title) || overlaps(subject, issueTitle);
    const zoneMatch = input.zones?.some((zone) => log.zones?.includes(zone)) ?? false;
    if ((!subjectMatch && !zoneMatch) || (log.kind === "service" && !issue && !subjectMatch)) continue;
    const warranty = activeWarranty(input, log, warranties);
    matches.push({
      logId: log.id, title: log.title, doneDate: log.doneDate, daysAgo,
      odometerKm: log.odometerKm, amountKopecks: log.amountKopecks,
      distanceSinceKm: input.odometerKm != null && log.odometerKm != null && input.odometerKm >= log.odometerKm
        ? input.odometerKm - log.odometerKm
        : null,
      matchedBy: subjectMatch ? (zoneMatch ? "both" : "subject") : "zone",
      ...(warranty ? { activeWarranty: warranty } : {}),
    });
  }
  return matches.sort((a, b) =>
    strength[b.matchedBy] - strength[a.matchedBy] || a.daysAgo - b.daysAgo || b.logId - a.logId,
  ).slice(0, 3);
}
