import { t } from "./i18n.ts";
import type { MarketWatch, OwnershipCost, RepairSellVerdict } from "@shared/types";

export const REPAIR_SELL_KEEP_MAX_PERCENT = 15;
export const REPAIR_SELL_BORDERLINE_MAX_PERCENT = 30;

export const REPAIR_SELL_VERDICT_LABELS: Record<RepairSellVerdict, string> = {
  keep: t("repair-vs-sell.worthMaintaining"),
  borderline: t("repair-vs-sell.closeCall"),
  consider_sell: t("repair-vs-sell.considerReplacing"),
};

export interface RepairVsSellInput {
  /** `otherKopecks` carries unlinked repair/service spend in the ownership read model. */
  cost: Pick<OwnershipCost, "days" | "serviceKopecks"> & { otherKopecks?: number | null };
  watch?: MarketWatch | null;
  upcomingReserveKopecks: number;
}

export interface RepairVsSellResult {
  verdict: RepairSellVerdict | null;
  verdictLabel: string | null;
  marketPriceKopecks: number;
  priceMonth: string;
  priceStale: boolean;
  annualServiceKopecks: number;
  upcomingReserveKopecks: number;
  projectedBurdenKopecks: number;
  sharePercent: number;
  barPercent: number;
}

function nonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export interface LatestMarketPrice {
  priceKopecks: number;
  month: string;
  stale: boolean;
}

export function latestMarketPrice(watch?: MarketWatch | null): LatestMarketPrice | null {
  if (!watch || !Array.isArray(watch.months) || watch.months.length === 0) return null;
  let latest: MarketWatch["months"][number] | null = null;
  for (const point of watch.months) {
    if (!Number.isFinite(point.priceKopecks) || point.priceKopecks <= 0) continue;
    if (!latest || point.month >= latest.month) latest = point;
  }
  if (!latest) return null;
  return {
    priceKopecks: latest.priceKopecks,
    month: latest.month,
    stale: Boolean(watch.stale),
  };
}

export function repairSellVerdict(sharePercent: number): RepairSellVerdict {
  if (sharePercent < REPAIR_SELL_KEEP_MAX_PERCENT) return "keep";
  if (sharePercent <= REPAIR_SELL_BORDERLINE_MAX_PERCENT) return "borderline";
  return "consider_sell";
}

/**
 * Compare the annualized realized service and unlinked repair spend plus the
 * 12-month planned maintenance reserve with the latest observed market price.
 */
export function calculateRepairVsSell(input: RepairVsSellInput): RepairVsSellResult | null {
  const price = latestMarketPrice(input.watch);
  if (!price) return null;
  const days = Number.isFinite(input.cost.days) && input.cost.days > 0 ? input.cost.days : 1;
  const serviceKopecks =
    typeof input.cost.serviceKopecks === "number" && Number.isFinite(input.cost.serviceKopecks)
      ? input.cost.serviceKopecks
      : 0;
  const annualizedService = serviceKopecks + nonNegative(input.cost.otherKopecks);
  const annualServiceKopecks = Math.max(0, Math.round((annualizedService * 365) / days));
  const upcomingReserveKopecks = Math.round(nonNegative(input.upcomingReserveKopecks));
  const projectedBurdenKopecks = annualServiceKopecks + upcomingReserveKopecks;
  const rawSharePercent = (projectedBurdenKopecks / price.priceKopecks) * 100;
  const verdict = days >= 365 ? repairSellVerdict(rawSharePercent) : null;
  const sharePercent = Math.round(rawSharePercent * 10) / 10;
  return {
    verdict,
    verdictLabel: verdict ? REPAIR_SELL_VERDICT_LABELS[verdict] : null,
    marketPriceKopecks: price.priceKopecks,
    priceMonth: price.month,
    priceStale: price.stale,
    annualServiceKopecks,
    upcomingReserveKopecks,
    projectedBurdenKopecks,
    sharePercent,
    barPercent: Math.min(100, Math.max(0, sharePercent)),
  };
}
