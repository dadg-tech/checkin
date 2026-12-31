import type { ForecastEntry, ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
import { buildForecast, mergeEstimatedObligations, projectRecurringPayments, reviewForecastOverlap, type BudgetPaymentTemplate } from "../lib/forecast.ts";
import { addDays } from "../lib/date.ts";

export const HOME_RESERVE_DAYS = 90;

/** The horizon starts today and includes every day through the 90th day. */
export function homeReserveUntil(today: string): string {
  return addDays(today, HOME_RESERVE_DAYS - 1);
}

export type HomeReserveSource = "live" | "server" | "none";

export interface HomeReserveInput {
  serverForecast?: ForecastResult & { asOf?: string };
  items?: MaintenanceItem[];
  readings?: OdometerReading[];
  templates?: readonly BudgetPaymentTemplate[];
  today: string;
}

export type HomeReserveEntry = (ForecastEntry & { key: string }) |
  (ReturnType<typeof projectRecurringPayments>[number] & { source: "recurring" });

export interface HomeReserveModel {
  source: HomeReserveSource;
  until: string;
  entries: HomeReserveEntry[];
  totalKopecks: number;
  nextPayment?: { date: string; amountKopecks: number };
  pricedCount: number;
  unknownCount: number;
  monthlyReserveKopecks: number;
  missingTarget: string[];
  unscheduled: string[];
  calendarOnly: string[];
  hasData: boolean;
  partialCoverage: boolean;
  hasOverlaps: boolean;
  incomplete: boolean;
}

function uniqueItems(items: MaintenanceItem[]): MaintenanceItem[] {
  const seen = new Set<number>();
  return items.filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function horizonEntries(entries: HomeReserveEntry[], today: string, until: string): HomeReserveEntry[] {
  const seen = new Set<string>();
  return entries
    .filter(entry => entry.date >= today && entry.date <= until)
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter(entry => {
      if (seen.has(entry.key)) return false;
      seen.add(entry.key);
      return true;
    });
}

export function buildHomeReserve({ serverForecast, items, readings, templates, today }: HomeReserveInput): HomeReserveModel {
  const until = homeReserveUntil(today);
  const live = items !== undefined && (readings !== undefined || serverForecast === undefined);
  const liveForecast = live
    ? mergeEstimatedObligations(buildForecast(uniqueItems(items), readings ?? [], today, 3, until), serverForecast, today, 3)
    : undefined;
  const forecast = liveForecast ?? serverForecast;
  const source: HomeReserveSource = liveForecast ? "live" : serverForecast ? "server" : "none";
  const datedEntries = horizonEntries([
    ...(forecast?.entries ?? []).map(entry => ({
      ...entry,
      key: entry.source === "estimated"
        ? `estimated:${entry.date}:${entry.title}`
        : `maintenance:${entry.itemId}:${entry.date}`,
    })),
    ...projectRecurringPayments(templates ?? [], today, 6).map(entry => ({ ...entry, source: "recurring" as const })),
  ], today, until);
  const overlaps = reviewForecastOverlap(
    datedEntries.filter(entry => entry.source !== "recurring"),
    datedEntries.filter(entry => entry.source === "recurring"),
  );
  const countedAsMaintenance = new Set<string>();
  const matchedMaintenance = new Set<ForecastEntry>();
  for (const overlap of overlaps.sort((a, b) =>
    Number(a.payment.amountKopecks == null) - Number(b.payment.amountKopecks == null))) {
    const match = overlap.planned.find(entry => entry.amountKopecks != null && !matchedMaintenance.has(entry));
    if (match) {
      matchedMaintenance.add(match);
      countedAsMaintenance.add(overlap.recurringKey);
    }
  }
  const entries = datedEntries.filter(entry => !countedAsMaintenance.has(entry.key));
  let nextPayment: HomeReserveModel["nextPayment"];
  let totalKopecks = 0;
  let pricedCount = 0;
  for (const entry of entries) {
    if (entry.amountKopecks == null) continue;
    nextPayment ??= { date: entry.date, amountKopecks: 0 };
    if (entry.date === nextPayment.date) nextPayment.amountKopecks += entry.amountKopecks;
    pricedCount += 1;
    totalKopecks += entry.amountKopecks;
  }
  const unknownCount = entries.length - pricedCount;
  const missingTarget = forecast?.missingTarget ?? [];
  const unscheduled = forecast?.unscheduled ?? [];
  const calendarOnly = forecast?.calendarOnly ?? [];
  const exactMaintenanceCoverage = live ? readings !== undefined
    : serverForecast?.asOf === today && serverForecast.until === until;
  const partialCoverage = !exactMaintenanceCoverage || templates === undefined;
  return {
    source,
    until,
    entries,
    totalKopecks,
    nextPayment,
    pricedCount,
    unknownCount,
    monthlyReserveKopecks: totalKopecks > 0 ? Math.ceil(totalKopecks / 3) : 0,
    missingTarget,
    unscheduled,
    calendarOnly,
    hasData: forecast !== undefined || templates !== undefined,
    partialCoverage,
    hasOverlaps: overlaps.length > 0,
    incomplete: partialCoverage || overlaps.length > 0 || unknownCount > 0 ||
      missingTarget.length > 0 || unscheduled.length > 0 || calendarOnly.length > 0,
  };
}
