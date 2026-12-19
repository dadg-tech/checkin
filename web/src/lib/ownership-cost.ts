import type { MarketWatch, OwnershipCost } from "@shared/types";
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
