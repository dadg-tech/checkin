import type { ExpenseCategory, MarketWatch, MonthlySummaryResponse, OdometerReading, OwnershipCost } from "@shared/types";
import { currentMonthIso, daysBetweenIsoDates, shiftMonth } from "./date.ts";

function roundedRatio(numerator: bigint, denominator: bigint) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return Number(numerator < 0n ? -rounded : rounded);
}

// Quotes are monthly averages, available only for completed months. Use
// matching endpoints when possible. This month's estimate uses the trend
// through last month only, never a later quote for an earlier period.
export function marketCost(cost: OwnershipCost, watch?: MarketWatch | null, currentMonth = currentMonthIso()) {
  if (!watch || watch.stale) return null;
  const endMonth = cost.through.slice(0, 7);
  const previous = shiftMonth(cost.from.slice(0, 7), -1);
  const quotes = watch.months.filter(point => point.month <= endMonth);
  const last = quotes.at(-1);
  if (!last) return null;
  const live = endMonth === currentMonth && shiftMonth(last.month, 1) === endMonth;
  if (!live && last.month !== endMonth) return null;
  // Project the latest trend only for a single, still open month. Longer
  // periods require an observed starting price to avoid extrapolating years.
  const first = live && cost.from.slice(0, 7) === endMonth
    ? quotes[0] : quotes.find(point => point.month === previous);
  if (!first || first === last) return null;
  const days = daysBetweenIsoDates(shiftMonth(first.month, 1) + "-01", shiftMonth(last.month, 1) + "-01");
  if (!days || days <= 0) return null;
  const loss = BigInt(first.priceKopecks) - BigInt(last.priceKopecks);
  const amount = roundedRatio(loss * BigInt(cost.days), BigInt(days));
  return { amount, from: first.month, through: last.month };
}

export function ownershipRates(cost: OwnershipCost, priceChange = 0) {
  const running = BigInt(cost.fuelWashKopecks) + BigInt(cost.parkingKopecks ?? 0) + BigInt(cost.otherKopecks);
  const maintenance = BigInt(cost.insuranceKopecks) + BigInt(cost.serviceKopecks) + BigInt(cost.tiresKopecks);
  const total = running + maintenance + BigInt(priceChange);
  return {
    total: Number(total),
    maintenance: Number(maintenance),
    perDay: roundedRatio(total, BigInt(cost.days)),
    perKm: cost.distanceKm ? roundedRatio(total, BigInt(cost.distanceKm)) : null,
  };
}

function boundaryDistance(month: string, readings: readonly OdometerReading[]): number | null {
  const reading = (date: string) => readings.reduce((max, row) => row.recordedDate === date ? Math.max(max, row.odometerKm) : max, -1);
  const first = reading(month + "-01");
  const last = reading(shiftMonth(month, 1) + "-01");
  return first >= 0 && last > first ? last - first : null;
}

function compareRates(next: number, nextUnits: number | null, before: number, beforeUnits: number | null) {
  if (!nextUnits || !beforeUnits || before <= 0) return { percent: null, reaches: (_threshold: number) => false };
  const base = BigInt(before) * BigInt(nextUnits);
  const change = BigInt(next) * BigInt(beforeUnits) - base;
  return {
    percent: Number(change) * 100 / Number(base),
    reaches: (threshold: number) => Number.isFinite(threshold) && threshold > 0 &&
      change * 10_000n >= base * BigInt(Math.round(threshold * 100)),
  };
}

export function compareCostMonths(current: MonthlySummaryResponse, previous: MonthlySummaryResponse, readings: readonly OdometerReading[] = []) {
  const comparable = (month: MonthlySummaryResponse) => month.entryCount > 0 &&
    (!month.trackingStartedOn || month.trackingStartedOn <= month.month + "-01");
  if (shiftMonth(previous.month, 1) !== current.month || !comparable(current) || !comparable(previous)) return null;
  const days = (month: string) => daysBetweenIsoDates(month + "-01", shiftMonth(month, 1) + "-01")!;
  const total = (month: MonthlySummaryResponse, category: ExpenseCategory) =>
    month.byCategory.find(group => group.category === category)?.totalKopecks ?? 0;
  const oneOff = (month: MonthlySummaryResponse) =>
    total(month, "service") + total(month, "insurance") + total(month, "tires") + total(month, "other");
  const categories = [...new Set([...current.byCategory, ...previous.byCategory].map(group => group.category))];
  const currentDays = days(current.month);
  const previousDays = days(previous.month);
  const currentFuel = total(current, "fuel");
  const previousFuel = total(previous, "fuel");
  const currentKm = boundaryDistance(current.month, readings);
  const previousKm = boundaryDistance(previous.month, readings);
  const perKm = compareRates(current.totalKopecks, currentKm, previous.totalKopecks, previousKm);
  const fuelPerKm = compareRates(currentFuel, currentKm, previousFuel, previousKm);
  return {
    perKm: perKm.percent,
    fuelPerKm: fuelPerKm.percent,
    perKmReaches: perKm.reaches,
    fuelPerKmReaches: fuelPerKm.reaches,
    categories: categories.map(category => {
      const previousTotal = total(previous, category);
      const currentTotal = total(current, category);
      return {
        category, before: previousTotal / previousDays, next: currentTotal / currentDays,
        ...compareRates(currentTotal, currentDays, previousTotal, previousDays),
      };
    }).sort((a, b) => Math.abs(b.next - b.before) - Math.abs(a.next - a.before)),
    oneOff: oneOff(current),
    previousOneOff: oneOff(previous),
  };
}
