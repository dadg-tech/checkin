import type { InstalledPart, PartCandidate, PartCandidateInput, PartPosition, PartTier, ServiceZone } from "@shared/types";

export interface PartHistory {
  current: InstalledPart;
  distanceKm: number | null;
  previous: { part: InstalledPart; distanceKm: number | null }[];
}

function distance(start: number | null, end: number | null): number | null {
  return start !== null && Number.isSafeInteger(start) && start >= 0
    && end !== null && Number.isSafeInteger(end) && end >= start && end <= 9_999_999 ? end - start : null;
}

export function partPositionKey({ zone, name, side, axle }: PartPosition): string {
  return [zone, side, axle, name.trim().replace(/\s+/gu, " ").toLowerCase()].join("/");
}

export function partPositionLabel({ name, side, axle }: PartPosition): string {
  return [
    name,
    axle && (axle === "front" ? "передняя ось" : "задняя ось"),
    side && (side === "left" ? "слева" : "справа"),
  ].filter(Boolean).join(" · ");
}

export function skuKey(value: string) {
  return value.toLowerCase().replace(/[^\p{L}\d]/gu, "");
}

function matches(value: string, query: string): boolean {
  const key = skuKey(query);
  return key ? skuKey(value).includes(key) : value.includes(query.trim());
}

export function matchesPart(part: Pick<PartCandidateInput, "sku" | "manufacturer">, sku: string, manufacturer: string): boolean {
  // Older installations stored the brand inside the SKU.
  return matches(part.sku, sku) && matches(part.manufacturer || part.sku, manufacturer);
}

// Keep consecutive installations together even when the brand or SKU changes.
// Never bridge two intervals across a missing reading.
export function partHistories(
  items: readonly InstalledPart[], odometerKm: number | null, odometerUpdatedAt?: string | null,
): PartHistory[] {
  const groups = new Map<string, PartHistory>();
  const newestFirst = items.slice().sort((a, b) =>
    b.doneDate.localeCompare(a.doneDate) || b.serviceLogId - a.serviceLogId);
  for (const part of newestFirst) {
    const key = partPositionKey(part);
    const history = groups.get(key);
    if (!history) {
      const currentKm = odometerUpdatedAt === null || (odometerUpdatedAt !== undefined && odometerUpdatedAt < part.doneDate)
        ? null : odometerKm;
      groups.set(key, { current: part, distanceKm: distance(part.odometerKm, currentKm), previous: [] });
      continue;
    }
    const next = history.previous.at(-1)?.part ?? history.current;
    history.previous.push({ part, distanceKm: distance(part.odometerKm, next.odometerKm) });
  }
  return [...groups.values()];
}

export const PART_TIER_LABELS: Record<Exclude<PartTier, "">, string> = { oem: "OEM", brand: "Бренд", analog: "Аналог" };

const tierOrder: Record<PartTier, number> = { oem: 0, brand: 1, analog: 2, "": 3 };

export interface PartPlanGroup {
  key: string;
  zone: ServiceZone;
  name: string;
  side: string;
  axle: string;
  variants: PartCandidate[];
  minPriceKopecks: number | null;
  maxPriceKopecks: number | null;
  savingsKopecks: number | null;
}

export function groupPartCandidates(items: readonly PartCandidate[]): PartPlanGroup[] {
  const positions = new Map<string, PartCandidate[]>();
  for (const item of items) {
    const key = partPositionKey(item);
    const variants = positions.get(key);
    if (variants) variants.push(item);
    else positions.set(key, [item]);
  }
  return Array.from(positions, ([key, variants]) => {
    const { zone, name, side = "", axle = "" } = variants[0]!;
    const prices = variants.flatMap(({ amountKopecks }) => amountKopecks == null ? [] : [amountKopecks]);
    const min = prices.length ? Math.min(...prices) : null;
    const max = prices.length ? Math.max(...prices) : null;
    variants.sort((a, b) => tierOrder[a.tier ?? ""] - tierOrder[b.tier ?? ""]
      || (a.amountKopecks ?? Number.MAX_SAFE_INTEGER) - (b.amountKopecks ?? Number.MAX_SAFE_INTEGER)
      || b.savedAt.localeCompare(a.savedAt));
    return {
      key, zone, name, side, axle, variants,
      minPriceKopecks: min, maxPriceKopecks: max,
      savingsKopecks: min !== null && max !== null && max > min ? max - min : null,
    };
  });
}

export function planBudgetSummary(groups: readonly PartPlanGroup[]): {
  pricedPositions: number;
  totalPositions: number;
  minTotalKopecks: number;
  maxTotalKopecks: number;
  savingsKopecks: number;
} {
  let pricedPositions = 0;
  let minTotalKopecks = 0;
  let maxTotalKopecks = 0;
  for (const group of groups) {
    if (group.minPriceKopecks === null || group.maxPriceKopecks === null) continue;
    pricedPositions++;
    minTotalKopecks += group.minPriceKopecks;
    maxTotalKopecks += group.maxPriceKopecks;
  }
  return { pricedPositions, totalPositions: groups.length, minTotalKopecks, maxTotalKopecks,
    savingsKopecks: maxTotalKopecks - minTotalKopecks };
}
