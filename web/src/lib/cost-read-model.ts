import type {
  ForecastEntry,
  ForecastResult,
  MaintenanceItem,
  MarketWatch,
  OdometerReading,
  OwnershipCost,
} from "@shared/types";
import { buildForecast, mergeEstimatedObligations, type ForecastMonths } from "./forecast.ts";
import { nextMaintenanceDate } from "./maintenance-format.ts";
import { marketCost, ownershipRates } from "./ownership-cost.ts";

export type { ForecastEntry } from "@shared/types";
export type { ForecastMonths } from "./forecast.ts";

export interface RealizedDepreciation {
  available: boolean;
  included: boolean;
  changeKopecks: number;
  fromMonth?: string;
  toMonth?: string;
}

export interface RealizedCost {
  from: string;
  through: string;
  days: number;
  distanceKm: number | null;
  totalKopecks: number;
  perKmKopecks: number | null;
  perDayKopecks: number;
  fuelWashKopecks: number;
  parkingKopecks: number;
  otherKopecks: number;
  maintenanceKopecks: number;
  serviceKopecks: number;
  insuranceKopecks: number;
  tiresKopecks: number;
  tireSets: number;
  tireMileageMissing: boolean;
  depreciation: RealizedDepreciation;
}

export interface ReserveMonthGroup {
  month: string;
  entries: ForecastEntry[];
  totalKopecks: number;
  pricedCount: number;
  unknownCount: number;
}

export interface ReserveCost {
  months: ForecastMonths;
  until: string;
  totalKopecks: number;
  monthlyReserveKopecks: number;
  entries: ForecastEntry[];
  groups: ReserveMonthGroup[];
  unknownCount: number;
  missingTarget: string[];
  unscheduled: string[];
  calendarOnly: string[];
  incomplete: boolean;
  hasData: boolean;
}

export interface CostReadModel {
  realized: RealizedCost | null;
  reserve: ReserveCost;
}

export interface CostReadModelInput {
  cost: OwnershipCost | undefined;
  watch: MarketWatch | null | undefined;
  includeMarket: boolean;
  currentMonth: string;
  serverForecast: ForecastResult | undefined;
  items: MaintenanceItem[] | undefined;
  readings: OdometerReading[] | undefined;
  today: string;
  months: ForecastMonths;
}

function addDays(iso: string, days: number): string {
  const date = new Date(iso + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Same inclusive-to-exclusive horizon as buildForecast, available before the plan loads. */
function horizonUntil(today: string, months: ForecastMonths): string {
  const next = nextMaintenanceDate(today, months);
  return next ? addDays(next, -1) : "";
}

function buildRealized(
  cost: OwnershipCost | undefined,
  watch: MarketWatch | null | undefined,
  includeMarket: boolean,
  currentMonth: string,
): RealizedCost | null {
  if (!cost) return null;
  const market = marketCost(cost, watch, currentMonth);
  const rates = ownershipRates(cost, includeMarket && market ? market.amount : 0);
  return {
    from: cost.from,
    through: cost.through,
    days: cost.days,
    distanceKm: cost.distanceKm,
    totalKopecks: rates.total,
    perKmKopecks: rates.perKm,
    perDayKopecks: rates.perDay,
    fuelWashKopecks: cost.fuelWashKopecks,
    parkingKopecks: cost.parkingKopecks ?? 0,
    otherKopecks: cost.otherKopecks,
    maintenanceKopecks: rates.maintenance,
    serviceKopecks: cost.serviceKopecks,
    insuranceKopecks: cost.insuranceKopecks,
    tiresKopecks: cost.tiresKopecks,
    tireSets: cost.tireSets,
    tireMileageMissing: cost.tireMileageMissing,
    depreciation: {
      available: market != null,
      included: market != null && includeMarket,
      changeKopecks: market?.amount ?? 0,
      ...(market ? { fromMonth: market.from, toMonth: market.through } : {}),
    },
  };
}

function buildReserveGroups(entries: ForecastEntry[]): ReserveMonthGroup[] {
  const groups: ReserveMonthGroup[] = [];
  for (const entry of entries) {
    const month = entry.date.slice(0, 7);
    let group = groups.at(-1);
    if (!group || group.month !== month) {
      group = { month, entries: [], totalKopecks: 0, pricedCount: 0, unknownCount: 0 };
      groups.push(group);
    }
    group.entries.push(entry);
    if (entry.amountKopecks == null) {
      group.unknownCount += 1;
    } else {
      group.totalKopecks += entry.amountKopecks;
      group.pricedCount += 1;
    }
  }
  return groups;
}

function buildReserve({
  serverForecast,
  items,
  readings,
  today,
  months,
}: Pick<CostReadModelInput, "serverForecast" | "items" | "readings" | "today" | "months">): ReserveCost {
  // The monthly summary already ships a 3-month forecast, so the default
  // horizon renders immediately. Once live maintenance and odometer data are
  // loaded every horizon is rebuilt from the same plan (including 6 and 12).
  const liveLoaded = items !== undefined && readings !== undefined;
  const forecast: ForecastResult | undefined = liveLoaded
    ? mergeEstimatedObligations(buildForecast(items, readings, today, months), serverForecast, today, months)
    : months === 3 ? serverForecast : undefined;

  const entries = forecast
    ? [...forecast.entries].sort((a, b) => a.date.localeCompare(b.date) || a.itemId - b.itemId)
    : [];
  return {
    months,
    until: forecast?.until ?? horizonUntil(today, months),
    totalKopecks: forecast?.totalKopecks ?? 0,
    monthlyReserveKopecks: forecast?.monthlyReserveKopecks ?? 0,
    entries,
    groups: buildReserveGroups(entries),
    unknownCount: forecast?.unknownCount ?? 0,
    missingTarget: forecast?.missingTarget ?? [],
    unscheduled: forecast?.unscheduled ?? [],
    calendarOnly: forecast?.calendarOnly ?? [],
    incomplete: forecast?.incomplete ?? false,
    hasData: forecast != null,
  };
}

/**
 * One canonical read model for the Unified Cost Screen: historical realized
 * TCO and the forward LCCA maintenance reserve stay separate and never leak
 * into each other's totals.
 */
export function buildCostReadModel(input: CostReadModelInput): CostReadModel {
  return {
    realized: buildRealized(input.cost, input.watch, input.includeMarket, input.currentMonth),
    reserve: buildReserve(input),
  };
}
