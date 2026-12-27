import type { ForecastEntry, ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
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

/** Project the plan from today (inclusive) to the same date N months later (exclusive). */
export function buildForecast(
  items: MaintenanceItem[],
  readings: OdometerReading[],
  today: string,
  months: ForecastMonths,
): ForecastResult {
  const until = addDays(nextMaintenanceDate(today, months)!, -1);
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

// Anchor each period to the original day so a short February cannot shift the rest of the year.
export function annualBudget(today: string, plan: ForecastResult, recurringKopecks: number) {
  const periods = Array.from({ length: 12 }, (_, index) => ({
    from: nextMaintenanceDate(today, index)!,
    until: addDays(nextMaintenanceDate(today, index + 1)!, -1),
    totalKopecks: recurringKopecks,
    unknownCount: 0,
  }));
  for (const entry of plan.entries) {
    const period = periods.find(p => entry.date >= p.from && entry.date <= p.until);
    if (!period) continue;
    if (entry.amountKopecks == null) period.unknownCount++;
    else period.totalKopecks += entry.amountKopecks;
  }
  const totalKopecks = periods.reduce((sum, p) => sum + p.totalKopecks, 0);
  const variation = Math.round(recurringKopecks * 12 / 10);
  return {
    periods,
    totalKopecks,
    monthlyKopecks: Math.ceil(totalKopecks / 12),
    lowerKopecks: totalKopecks - variation,
    higherKopecks: totalKopecks + variation,
  };
}
