import type { ExpenseCategory } from "@shared/types";
import { daysBetweenIsoDates, isValidIsoDate } from "./date.ts";

const ODOMETER_GAP_KM = 1000;
const STALE_LEDGER_DAYS = 45;

export interface AccountingGapExpense {
  date: string;
  category: ExpenseCategory;
  odometerKm: number | null;
  isRefund?: boolean;
}

export interface AccountingGapReading {
  odometerKm: number;
  recordedDate: string;
}

export type AccountingGap =
  | {
      kind: "odometer_without_fuel";
      key: string;
      deltaKm: number;
      fromDate: string;
      toDate: string;
    }
  | {
      kind: "stale_ledger";
      key: string;
      daysSinceLast: number;
      lastDate: string;
    };

interface OdometerCandidate {
  deltaKm: number;
  fromDate: string;
  toDate: string;
}

interface FuelPoint {
  date: string;
  odometerKm: number | null;
}

function compareCandidates(a: OdometerCandidate, b: OdometerCandidate): number {
  if (a.deltaKm !== b.deltaKm) return b.deltaKm - a.deltaKm;
  if (a.toDate !== b.toDate) return b.toDate.localeCompare(a.toDate);
  return a.fromDate.localeCompare(b.fromDate);
}

function hasFuelInWindow(
  fuels: readonly FuelPoint[],
  fromDate: string,
  fromKm: number,
  toDate: string,
  toKm: number,
  anchor?: FuelPoint,
): boolean {
  return fuels.some((fuel) => {
    if (fuel === anchor) return false;
    const inDates = fuel.date > fromDate && fuel.date <= toDate;
    const inOdometer =
      fuel.odometerKm !== null && fuel.odometerKm > fromKm && fuel.odometerKm <= toKm;
    return inDates || inOdometer;
  });
}

function findOdometerGap(
  expenses: readonly AccountingGapExpense[],
  readings: readonly AccountingGapReading[],
  historyTruncated: boolean,
): OdometerCandidate | null {
  // The history endpoint caps the response at 100 rows. When the slice is
  // truncated, only readings inside the verified expense window are safe to
  // compare: older readings precede the cutoff and would look like gaps.
  let coverageStart: string | null = null;
  if (historyTruncated) {
    const expenseDates = expenses
      .map((expense) => expense.date)
      .filter(isValidIsoDate);
    if (expenseDates.length === 0) return null;
    coverageStart = expenseDates.reduce((earliest, date) => (date < earliest ? date : earliest));
  }

  const points = readings
    .filter(
      (reading) =>
        Number.isFinite(reading.odometerKm) &&
        reading.odometerKm > 0 &&
        isValidIsoDate(reading.recordedDate) &&
        (coverageStart === null || reading.recordedDate >= coverageStart),
    )
    .map((reading) => ({ date: reading.recordedDate, km: reading.odometerKm }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.km - b.km);

  if (points.length === 0) return null;

  const fuels: FuelPoint[] = expenses
    .filter(
      (expense) =>
        expense.category === "fuel" &&
        !expense.isRefund &&
        isValidIsoDate(expense.date),
    )
    .map((expense) => ({
      date: expense.date,
      odometerKm:
        expense.odometerKm !== null && Number.isFinite(expense.odometerKm) && expense.odometerKm > 0
          ? expense.odometerKm
          : null,
    }));

  const candidates: OdometerCandidate[] = [];

  // Any pair of readings more than 1000 km apart with no fuel recorded in the window.
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const from = points[i]!;
      const to = points[j]!;
      const deltaKm = to.km - from.km;
      if (deltaKm < ODOMETER_GAP_KM) continue;
      if (hasFuelInWindow(fuels, from.date, from.km, to.date, to.km)) continue;
      candidates.push({ deltaKm, fromDate: from.date, toDate: to.date });
    }
  }

  // The last refuel's odometer against the latest known reading.
  const latestReading = points.at(-1)!;
  const lastFuel = fuels
    .filter((fuel) => fuel.odometerKm !== null)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.odometerKm! - b.odometerKm!))
    .at(-1);
  if (lastFuel && lastFuel.odometerKm !== null && lastFuel.date <= latestReading.date) {
    const deltaKm = latestReading.km - lastFuel.odometerKm;
    if (
      deltaKm >= ODOMETER_GAP_KM &&
      !hasFuelInWindow(
        fuels,
        lastFuel.date,
        lastFuel.odometerKm,
        latestReading.date,
        latestReading.km,
        lastFuel,
      )
    ) {
      candidates.push({
        deltaKm,
        fromDate: lastFuel.date,
        toDate: latestReading.date,
      });
    }
  }

  return candidates.sort(compareCandidates)[0] ?? null;
}

export function detectAccountingGaps({
  expenses,
  readings,
  today,
  historyTruncated = false,
}: {
  expenses: readonly AccountingGapExpense[];
  readings: readonly AccountingGapReading[];
  today: string;
  /** True when the expense slice is capped (latest 100 rows) and misses older history. */
  historyTruncated?: boolean;
}): AccountingGap | null {
  const odometerGap = findOdometerGap(expenses, readings, historyTruncated);
  if (odometerGap) {
    return {
      kind: "odometer_without_fuel",
      key: `odometer_without_fuel:${odometerGap.fromDate}:${odometerGap.toDate}:${odometerGap.deltaKm}`,
      ...odometerGap,
    };
  }

  const expenseDates = expenses
    .map((expense) => expense.date)
    .filter(isValidIsoDate);
  if (expenseDates.length > 0) {
    const lastDate = expenseDates.reduce((latest, date) => (date > latest ? date : latest));
    const daysSinceLast = daysBetweenIsoDates(lastDate, today);
    if (daysSinceLast !== null && daysSinceLast >= STALE_LEDGER_DAYS) {
      return {
        kind: "stale_ledger",
        key: `stale_ledger:${lastDate}`,
        daysSinceLast,
        lastDate,
      };
    }
  }

  return null;
}
