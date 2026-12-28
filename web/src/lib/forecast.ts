import type { ExpenseTemplate, ForecastEntry, ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
import { daysBetweenIsoDates } from "./date.ts";
import { nextMaintenanceDate } from "./maintenance-format.ts";

export type ForecastMonths = 3 | 6 | 12;

export type { ForecastEntry } from "@shared/types";

function addDays(iso: string, days: number) {
  const date = new Date(iso + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Match the maintenance API: highest reading on each of the two boundary days.
export function mileageRate(readings: OdometerReading[], today: string) {
  const cutoff = addDays(today, -90);
  let first: OdometerReading | undefined;
  let last: OdometerReading | undefined;
  for (const reading of readings) {
    const day = reading.recordedDate;
    if (day > today) return null;
    if (day < cutoff) continue;
    if (!first || day < first.recordedDate || (day === first.recordedDate && reading.odometerKm > first.odometerKm)) {
      first = reading;
    }
    if (!last || day > last.recordedDate || (day === last.recordedDate && reading.odometerKm > last.odometerKm)) {
      last = reading;
    }
  }
  if (!first || !last || last.odometerKm <= first.odometerKm) return null;
  const days = daysBetweenIsoDates(first.recordedDate, last.recordedDate);
  return days ? { days, km: last.odometerKm - first.odometerKm, currentKm: last.odometerKm } : null;
}

function mileageDate(start: string, km: number | null, rate: ReturnType<typeof mileageRate>): string | null {
  if (km == null) return null;
  if (km <= 0) return start;
  if (!rate) return null;
  const days = Math.ceil((km * rate.days) / rate.km);
  // Very slow growth and a distant target can exceed the JS Date range.
  return days > 366 ? null : addDays(start, days);
}

/** Project the plan from today through the inclusive end date. */
export function buildForecast(
  items: MaintenanceItem[],
  readings: OdometerReading[],
  today: string,
  months: ForecastMonths,
  until = addDays(nextMaintenanceDate(today, months)!, -1),
): ForecastResult {
  const rate = mileageRate(readings, today);
  const entries: ForecastEntry[] = [];
  const missingTarget: string[] = [];
  const unscheduled: string[] = [];
  const calendarOnly: string[] = [];
  let totalKopecks = 0;
  let unknownCount = 0;

  for (const item of items) {
    // Editing a plan can clear both deadlines without removing the interval.
    // Completed one-off jobs also lack deadlines but have no interval.
    if (!item.dueDate && item.dueOdometerKm == null && item.kmRemaining == null && !item.estimatedDueDate &&
        (item.intervalMonths || item.intervalKm)) {
      missingTarget.push(item.title);
      continue;
    }
    const amountKopecks = item.expectedAmountKopecks ?? item.lastAmountKopecks ?? null;
    const source = item.expectedAmountKopecks != null ? "plan" : amountKopecks != null ? "history" : "unknown";
    let calendar = item.dueDate;
    let distance = item.kmRemaining ?? (item.dueOdometerKm != null && rate ? item.dueOdometerKm - rate.currentKm : null);
    let overdue = item.status === "overdue" || (calendar != null && calendar < today) || (distance != null && distance < 0);
    let mileage = item.estimatedDueDate ?? mileageDate(today, distance, rate);
    let needsRate = item.dueOdometerKm != null || distance != null;

    // Model a completion at the earlier deadline. An overdue job is counted once
    // today, never once for each missed interval.
    while (true) {
      if (!overdue && needsRate && !mileage && !rate) {
        if (!calendar) unscheduled.push(item.title);
        else if (!calendarOnly.includes(item.title)) calendarOnly.push(item.title);
      }
      const byMileage = mileage != null && (!calendar || mileage < calendar);
      const due = overdue ? today : byMileage ? mileage : calendar;
      if (!due || due > until) break;
      const date = due < today ? today : due;
      entries.push({
        itemId: item.id, title: item.title, date, amountKopecks, source,
        reason: overdue ? "overdue" : byMileage ? "mileage" : "date",
      });
      if (amountKopecks == null) unknownCount++;
      else totalKopecks += amountKopecks;
      if (date === until) break;

      calendar = item.intervalMonths && item.intervalMonths > 0 ? nextMaintenanceDate(date, item.intervalMonths) : null;
      distance = item.intervalKm && item.intervalKm > 0 ? item.intervalKm : null;
      needsRate = distance != null;
      mileage = mileageDate(date, distance, rate);
      overdue = false;
    }
  }

  entries.sort((a, b) => a.date.localeCompare(b.date) || a.itemId - b.itemId);
  const monthlyReserveKopecks = Number((BigInt(totalKopecks) + BigInt(months - 1)) / BigInt(months));
  return {
    until, entries, totalKopecks, monthlyReserveKopecks, unknownCount, missingTarget, unscheduled, calendarOnly,
    incomplete: unknownCount > 0 || missingTarget.length > 0 || unscheduled.length > 0 || calendarOnly.length > 0,
  };
}

function obligationKey(entry: ForecastEntry): string {
  return `${entry.source}:${entry.date}:${entry.title}:${entry.itemId}`;
}

/** Preserve non-maintenance server obligations (for example transport tax) when live maintenance rebuilds the plan. */
export function mergeEstimatedObligations(
  forecast: ForecastResult,
  serverForecast: ForecastResult | undefined,
  today: string,
  months: ForecastMonths,
): ForecastResult {
  if (!serverForecast) return forecast;
  const keys = new Set(forecast.entries.map(obligationKey));
  const candidates: ForecastEntry[] = [
    ...(serverForecast.estimatedObligations ?? []).map(obligation => ({
      itemId: 0,
      title: obligation.title,
      date: obligation.date,
      amountKopecks: obligation.amountKopecks,
      source: "estimated" as const,
      reason: "estimated" as const,
    })),
    ...serverForecast.entries.filter(entry => entry.source === "estimated"),
  ];
  const added: ForecastEntry[] = [];
  for (const entry of candidates) {
    if (entry.date < today || entry.date > forecast.until) continue;
    const key = obligationKey(entry);
    if (keys.has(key)) continue;
    keys.add(key);
    added.push(entry);
  }
  if (!added.length) return forecast;
  const entries = [...forecast.entries, ...added].sort((a, b) =>
    a.date.localeCompare(b.date) || a.itemId - b.itemId || a.title.localeCompare(b.title));
  let totalKopecks = forecast.totalKopecks;
  let unknownCount = forecast.unknownCount;
  for (const entry of added) {
    if (entry.amountKopecks == null) unknownCount += 1;
    else totalKopecks += entry.amountKopecks;
  }
  const monthlyReserveKopecks = Number((BigInt(totalKopecks) + BigInt(months - 1)) / BigInt(months));
  return {
    ...forecast,
    entries,
    totalKopecks,
    monthlyReserveKopecks,
    unknownCount,
    incomplete: forecast.incomplete || unknownCount > 0,
  };
}

type PaymentSchedule = Pick<ExpenseTemplate, "recurrenceKind" | "recurrenceDay" | "recurrenceMonth">;

// Match the server calendar, including quarterly anchors and short months.
export function nextRecurringDate(schedule: PaymentSchedule, from: string): string | null {
  const day = schedule.recurrenceDay;
  if (!day || !schedule.recurrenceKind) return null;
  const month = Number(from.slice(5, 7));
  const step = schedule.recurrenceKind === "yearly" ? 12 : schedule.recurrenceKind === "quarterly" ? 3 : 1;
  const anchor = step === 12 ? schedule.recurrenceMonth : step === 3 ? month - (month - 1) % 3 : month;
  if (!anchor) return null;
  const start = `${from.slice(0, 4)}-${String(anchor).padStart(2, "0")}-01`;
  for (let offset = 0; ; offset += step) {
    const first = nextMaintenanceDate(start, offset)!;
    const last = addDays(nextMaintenanceDate(first, 1)!, -1);
    const candidate = `${first.slice(0, 8)}${String(Math.min(day, Number(last.slice(8)))).padStart(2, "0")}`;
    if (candidate >= from) return candidate;
  }
}

export type BudgetPaymentTemplate = PaymentSchedule & Pick<ExpenseTemplate, "id" | "name" | "amountKopecks" | "nextDueDate">;

export function projectRecurringPayments(templates: readonly BudgetPaymentTemplate[], today: string, months: ForecastMonths) {
  const end = nextMaintenanceDate(today, months)!;
  const entries = templates.flatMap(template => {
    const due = template.nextDueDate;
    if (!due || !template.recurrenceKind) return [];
    const payments = [];
    // nextDueDate is the first outstanding occurrence and can be postponed.
    // Later occurrences always follow the template's calendar rather than the postponed day.
    for (let date: string | null = due; date && date < end; date = nextRecurringDate(template, addDays(date, 1))) {
      payments.push({
        key: `recurring:${template.id}:${date}`,
        templateId: template.id,
        title: template.name,
        dueDate: date,
        date: date < today ? today : date,
        amountKopecks: template.amountKopecks,
      });
    }
    return payments;
  });
  return entries.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

export type RecurringForecastPayment = ReturnType<typeof projectRecurringPayments>[number];

export function reviewForecastOverlap(plan: readonly ForecastEntry[], recurring: readonly RecurringForecastPayment[]) {
  const titleKey = (title: string) => title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return recurring.flatMap(payment => {
    const title = titleKey(payment.title);
    const matches = plan.filter(entry => title && title === titleKey(entry.title) &&
      [payment.date, payment.dueDate].includes(entry.date) &&
      (entry.amountKopecks == null || payment.amountKopecks == null || entry.amountKopecks === payment.amountKopecks));
    return matches.length ? [{ recurringKey: payment.key, payment, planned: matches }] : [];
  });
}

export type BudgetOverlapResolution = "once" | "both";

export interface SpendingBudgetInput {
  today: string;
  months: ForecastMonths;
  plan: ForecastResult;
  templates?: readonly BudgetPaymentTemplate[];
  runningKopecks: number | null;
  seasonal?: { springKopecks: number; autumnKopecks: number };
  variationPercent?: number;
  runningIncomplete?: boolean;
  overlapResolutions?: Readonly<Partial<Record<string, BudgetOverlapResolution>>>;
}

export function buildSpendingBudget({
  today, months, plan, templates, runningKopecks, seasonal, variationPercent = 10,
  runningIncomplete = false, overlapResolutions = {},
}: SpendingBudgetInput) {
  const periods = Array.from({ length: months }, (_, offset) => ({
    from: nextMaintenanceDate(today, offset)!,
    until: addDays(nextMaintenanceDate(today, offset + 1)!, -1),
    plannedKopecks: 0,
    recurringKopecks: 0,
    seasonalKopecks: 0,
    maintenanceIds: new Set<number>(),
    templateIds: new Set<number>(),
    unknownCount: 0,
    totalKopecks: 0,
  }));
  const findPeriod = (date: string) => periods.find(period => date >= period.from && date <= period.until);
  for (const entry of plan.entries) {
    const period = findPeriod(entry.date);
    if (!period) continue;
    period.maintenanceIds.add(entry.itemId);
    period.plannedKopecks += entry.amountKopecks ?? 0;
    period.unknownCount += Number(entry.amountKopecks == null);
  }
  const recurring = projectRecurringPayments(templates ?? [], today, months);
  const candidates = reviewForecastOverlap(plan.entries.filter(entry => findPeriod(entry.date)), recurring);
  const assigned = new Set<ForecastEntry>();
  const countOnce = new Set<string>();
  const visible = new Set<string>();
  for (const { recurringKey, planned } of [...candidates].sort((a, b) =>
    Number(overlapResolutions[b.recurringKey] === "once") - Number(overlapResolutions[a.recurringKey] === "once"))) {
    if (overlapResolutions[recurringKey] === "both") {
      visible.add(recurringKey);
      continue;
    }
    const available = planned.filter(entry => !assigned.has(entry));
    const match = available.find(entry => entry.amountKopecks != null) ?? available[0];
    if (!match) continue;
    assigned.add(match);
    visible.add(recurringKey);
    if (match.amountKopecks != null) countOnce.add(recurringKey);
  }
  const overlaps = candidates.filter(({ recurringKey }) => visible.has(recurringKey));
  for (const entry of recurring) {
    const period = findPeriod(entry.date)!;
    period.templateIds.add(entry.templateId);
    if (countOnce.has(entry.key)) continue;
    period.recurringKopecks += entry.amountKopecks ?? 0;
    period.unknownCount += Number(entry.amountKopecks == null);
  }
  if (seasonal) {
    const year = Number(today.slice(0, 4));
    for (const y of [year, year + 1]) {
      for (const [day, amount] of [["04-15", seasonal.springKopecks], ["10-15", seasonal.autumnKopecks]] as const) {
        const period = findPeriod(`${y}-${day}`);
        if (period) period.seasonalKopecks += amount;
      }
    }
  }
  for (const period of periods) {
    period.totalKopecks = period.plannedKopecks + period.recurringKopecks + period.seasonalKopecks + (runningKopecks ?? 0);
  }
  const totalKopecks = periods.reduce((sum, period) => sum + period.totalKopecks, 0);
  const unknownCount = periods.reduce((sum, period) => sum + period.unknownCount, 0);
  const variation = Math.round((runningKopecks ?? 0) * months * variationPercent / 100);
  return {
    periods, recurring, overlaps, totalKopecks, unknownCount,
    monthlyReserveKopecks: Math.ceil(totalKopecks / months),
    lowerKopecks: totalKopecks - variation,
    higherKopecks: totalKopecks + variation,
    incomplete: plan.incomplete || unknownCount > 0 || templates == null || runningKopecks == null ||
      runningIncomplete || overlaps.some(({ recurringKey }) => overlapResolutions[recurringKey] == null),
  };
}
