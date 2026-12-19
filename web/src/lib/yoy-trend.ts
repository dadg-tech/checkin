import type { MonthlyExpensePoint } from "@shared/types";
import { todayIso } from "./date.ts";

export interface YoYTrendOptions {
  /** In-progress calendar month (YYYY-MM); defaults to the current month. */
  currentMonth?: string;
}

export interface YoYMonthPair {
  month: string;
  previousMonth: string;
  currentKopecks: number;
  previousKopecks: number;
  entryCount: number;
  previousEntryCount: number;
  deltaKopecks: number;
  deltaPercent: number | null;
  /** True for the latest month when it is the still-open calendar month. */
  inProgress: boolean;
}

export interface YoYTrendSummary {
  months: YoYMonthPair[];
  currentTotalKopecks: number;
  previousTotalKopecks: number;
  totalDeltaKopecks: number;
  totalDeltaPercent: number | null;
  /** Latest month excluded from totals because it is still in progress. */
  inProgressMonth: string | null;
}

function roundedDeltaPercent(delta: number, previous: number): number | null {
  if (previous === 0) return null;
  const rounded = Math.round((Math.abs(delta) * 100) / Math.abs(previous));
  return delta < 0 ? -rounded : rounded;
}

export function shiftMonthYear(month: string, deltaYears: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return month;
  const year = Number(match[1]) + Math.trunc(deltaYears);
  return `${String(year).padStart(4, "0")}-${match[2]}`;
}

export function pairYoYMonths(
  current: readonly MonthlyExpensePoint[],
  previous: readonly MonthlyExpensePoint[],
  options?: YoYTrendOptions,
): YoYTrendSummary {
  const currentMonth = options?.currentMonth ?? todayIso().slice(0, 7);
  const latestMonth = current.reduce<string | null>(
    (latest, item) => (latest === null || item.month > latest ? item.month : latest),
    null,
  );
  const inProgressMonth = latestMonth === currentMonth ? currentMonth : null;
  const previousByMonth = new Map(previous.map((item) => [item.month, item]));
  const months = current.map((item): YoYMonthPair => {
    const previousMonth = shiftMonthYear(item.month, -1);
    const match = previousByMonth.get(previousMonth);
    const previousKopecks = match?.totalKopecks ?? 0;
    const deltaKopecks = item.totalKopecks - previousKopecks;
    return {
      month: item.month,
      previousMonth,
      currentKopecks: item.totalKopecks,
      previousKopecks,
      entryCount: item.entryCount,
      previousEntryCount: match?.entryCount ?? 0,
      deltaKopecks,
      deltaPercent: roundedDeltaPercent(deltaKopecks, previousKopecks),
      inProgress: item.month === inProgressMonth,
    };
  });

  const completedMonths = months.filter((item) => !item.inProgress);
  const currentTotalKopecks = completedMonths.reduce((sum, item) => sum + item.currentKopecks, 0);
  const previousTotalKopecks = completedMonths.reduce((sum, item) => sum + item.previousKopecks, 0);
  const totalDeltaKopecks = currentTotalKopecks - previousTotalKopecks;
  return {
    months,
    currentTotalKopecks,
    previousTotalKopecks,
    totalDeltaKopecks,
    totalDeltaPercent: roundedDeltaPercent(totalDeltaKopecks, previousTotalKopecks),
    inProgressMonth,
  };
}
