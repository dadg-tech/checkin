import { t } from "./i18n.ts";
import type {
  CarIssue,
  MaintenanceItem,
  MaintenanceOverviewResponse,
  ServiceZone,
  SubsystemStatus,
  VehicleSubsystemSummary,
} from "@shared/types";
import { daysSinceIsoDate } from "./date.ts";
import { healthIndex } from "./health-index.ts";
import { zoneIds, zoneNames } from "./service-map.ts";

export type HealthTone = "good" | "warn" | "bad";

export type HealthFactor = { points: number } & (
  | { kind: "issue"; issue: CarIssue }
  | { kind: "service"; item: MaintenanceItem }
);

export type VehicleHeroHealth =
  | { kind: "score"; score: number; tone: HealthTone; factors: HealthFactor[]; planned: number; open: number }
  | { kind: "missing_schedule"; open: number }
  | { kind: "stale_odometer"; planned: number; open: number; odometerKm: number | null; ageDays: number | null }
  | { kind: "no_data" };

export interface HeroSubsystem {
  zone: ServiceZone;
  label: string;
  status: SubsystemStatus;
  recordCount: number;
  urgentCount: number;
  soonCount: number;
}

export type VehicleHeroEvent =
  | { kind: "issue"; issue: CarIssue }
  | { kind: "maintenance"; item: MaintenanceItem }
  | null;

export interface VehicleHeroReadModel {
  health: VehicleHeroHealth;
  subsystems: {
    items: HeroSubsystem[];
    observedCount: number;
    urgentCount: number;
    soonCount: number;
    unassignedCount: number;
  };
  nextEvent: VehicleHeroEvent;
  disclaimer: string;
}

export interface VehicleHeroInput {
  maintenance?: (Pick<MaintenanceOverviewResponse, "items" | "odometerKm" | "odometerUpdatedAt"> & {
    subsystems?: VehicleSubsystemSummary;
  }) | undefined;
  issues?: CarIssue[] | undefined;
  today: string;
}

export const vehicleHeroDisclaimer = t("vehicle-hub.basedOnYourRecordsWithoutLiveSensorReadings");

export const subsystemStatusLabels: Record<SubsystemStatus, string> = {
  no_data: t("vehicle-hub.noData"),
  ok: t("vehicle-hub.ok"),
  soon: t("vehicle-hub.serviceDueSoon"),
  urgent: t("vehicle-hub.needsAttention"),
};

export const healthToneLabels: Record<HealthTone, string> = {
  good: t("vehicle-hub.excellent"),
  warn: t("vehicle-hub.needsAttention2"),
  bad: t("vehicle-hub.serviceNeeded"),
};

const issueSeverityRank: Record<CarIssue["severity"], number> = { high: 0, medium: 1, low: 2 };

export function healthTone(score: number): HealthTone {
  if (score >= 80) return "good";
  if (score >= 55) return "warn";
  return "bad";
}

function finiteOrInfinity(value: number | null): number {
  return value === null ? Number.POSITIVE_INFINITY : value;
}

function compareScheduled(a: MaintenanceItem, b: MaintenanceItem) {
  const aDate = a.dueDate ?? a.estimatedDueDate;
  const bDate = b.dueDate ?? b.estimatedDueDate;
  if (aDate && bDate && aDate !== bDate) return aDate.localeCompare(bDate);
  if (aDate && !bDate) return -1;
  if (!aDate && bDate) return 1;
  const aDays = finiteOrInfinity(a.daysRemaining);
  const bDays = finiteOrInfinity(b.daysRemaining);
  if (aDays !== bDays) return aDays === Number.POSITIVE_INFINITY ? 1 : bDays === Number.POSITIVE_INFINITY ? -1 : aDays - bDays;
  const aKm = finiteOrInfinity(a.kmRemaining);
  const bKm = finiteOrInfinity(b.kmRemaining);
  if (aKm !== bKm) return aKm === Number.POSITIVE_INFINITY ? 1 : bKm === Number.POSITIVE_INFINITY ? -1 : aKm - bKm;
  return a.id - b.id;
}

function buildSubsystems(maintenance: VehicleHeroInput["maintenance"]): VehicleHeroReadModel["subsystems"] {
  const provided = maintenance?.subsystems;
  const byZone = new Map<ServiceZone, VehicleSubsystemSummary["items"][number]>();
  for (const item of provided?.items ?? []) byZone.set(item.zone, item);
  const items: HeroSubsystem[] = zoneIds.map((zone) => {
    const item = byZone.get(zone);
    const recordCount = item?.recordCount ?? 0;
    const urgentCount = item?.urgentCount ?? 0;
    const soonCount = item?.soonCount ?? 0;
    // A subsystem with no records is unobserved, never healthy.
    const status: SubsystemStatus = recordCount === 0 ? "no_data" : item?.status ?? "no_data";
    return {
      zone,
      label: zoneNames[zone],
      status: status === "ok" && recordCount === 0 ? "no_data" : status,
      recordCount,
      urgentCount,
      soonCount,
    };
  });
  return {
    items,
    observedCount: items.filter((item) => item.recordCount > 0).length,
    urgentCount: items.filter((item) => item.status === "urgent").length,
    soonCount: items.filter((item) => item.status === "soon").length,
    unassignedCount: provided?.unassignedCount ?? 0,
  };
}

function buildNextEvent(items: MaintenanceItem[], openIssues: CarIssue[]): VehicleHeroEvent {
  const issue = [...openIssues].sort((a, b) =>
    issueSeverityRank[a.severity] - issueSeverityRank[b.severity] ||
    a.reportedDate.localeCompare(b.reportedDate) ||
    a.id - b.id,
  )[0];
  if (issue) return { kind: "issue", issue };

  const serviceItems = items.filter((item) => item.kind === "service");
  const attention = serviceItems
    .filter((item) => item.status === "overdue" || item.status === "due_soon")
    .sort((a, b) => {
      const rank = (item: MaintenanceItem) => (item.status === "overdue" ? 0 : 1);
      return rank(a) - rank(b) ||
        finiteOrInfinity(a.daysRemaining) - finiteOrInfinity(b.daysRemaining) ||
        finiteOrInfinity(a.kmRemaining) - finiteOrInfinity(b.kmRemaining) ||
        a.id - b.id;
    })[0];
  if (attention) return { kind: "maintenance", item: attention };

  const scheduled = serviceItems
    .filter((item) => item.status === "ok" && (item.dueDate !== null || item.dueOdometerKm !== null))
    .sort(compareScheduled)[0];
  return scheduled ? { kind: "maintenance", item: scheduled } : null;
}

export function buildVehicleHeroReadModel({ maintenance, issues, today }: VehicleHeroInput): VehicleHeroReadModel {
  const items = maintenance?.items ?? [];
  const allIssues = issues ?? [];
  const openIssues = allIssues.filter((issue) => issue.status === "open");
  const planned = items.filter((item) =>
    item.kind === "service" && (item.dueDate !== null || item.dueOdometerKm !== null));
  const index = healthIndex(
    maintenance ?? { items: [], odometerKm: 0, odometerUpdatedAt: null },
    allIssues,
    today,
  );

  let health: VehicleHeroHealth;
  if (!maintenance && allIssues.length === 0 || !index) {
    health = { kind: "no_data" };
  } else if ("missing" in index) {
    if (index.missing === "schedule") {
      health = { kind: "missing_schedule", open: openIssues.length };
    } else {
      const odometerKm = maintenance?.odometerKm && maintenance.odometerKm > 0
        ? maintenance.odometerKm
        : null;
      health = {
        kind: "stale_odometer",
        planned: planned.length,
        open: openIssues.length,
        odometerKm,
        ageDays: daysSinceIsoDate(maintenance?.odometerUpdatedAt, today),
      };
    }
  } else {
    health = {
      kind: "score",
      score: index.score,
      tone: healthTone(index.score),
      factors: index.factors,
      planned: index.planned,
      open: index.open,
    };
  }

  return {
    health,
    subsystems: buildSubsystems(maintenance),
    nextEvent: buildNextEvent(items, openIssues),
    disclaimer: vehicleHeroDisclaimer,
  };
}
