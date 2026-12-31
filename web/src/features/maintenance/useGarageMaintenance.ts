import { useModuleFeatures } from "../../lib/module-features.ts";
import { useEffect, useMemo, useState } from "react";
import type { CarIssue, CarResponse, InspectionTemplateInput, MaintenanceItem, MaintenanceKind, ServiceZone } from "@shared/types";
import type { OwnershipAction } from "../../components/ownership/OwnershipEntry.tsx";
import { isConnectionError } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { isBmw, type ZoneSheetState } from "../../lib/service-map.ts";
import type { TabId } from "../../lib/tab-memory.ts";
import {
  useCarPassportQuery, useIssuesQuery, useMaintenanceQuery, usePilotQuery,
  useRemindersQuery, useServiceLogsQuery,
} from "../../lib/queries.ts";

export type WorkTarget =
  | { kind: "maintenance"; item: MaintenanceItem }
  | { kind: "issue"; issue: CarIssue };

export type MaintenanceSheetState =
  | ZoneSheetState
  | OwnershipAction
  | { kind: "addItem"; initialKind: MaintenanceKind }
  | { kind: "addSupply"; idempotencyKey: string }
  | { kind: "editItem"; item: MaintenanceItem }
  | { kind: "issue"; issue: CarIssue | null }
  | { kind: "pilot"; source?: { kind: "maintenance" | "issue"; id: number } }
  | { kind: "guide"; section?: "engine" | "transmission" }
  | { kind: "inspections"; draft?: InspectionTemplateInput }
  | { kind: "symptoms"; initialZone?: ServiceZone; startAdding?: boolean; entryId?: number }
  | { kind: "trips" }
  | { kind: "work"; target: WorkTarget; idempotencyKey: string }
  | { kind: "postpone"; item: MaintenanceItem };

interface MaintenanceInputs {
  tab: TabId;
  isJournalTabOpen: boolean;
  isArchived: boolean;
  car: CarResponse | undefined;
}

export function useGarageMaintenance({ tab, isJournalTabOpen, isArchived, car }: MaintenanceInputs) {
  const features = useModuleFeatures();
  const { manageCar } = useGarageAccess();
  const { api: carApi } = useCarScope();
  const [maintenanceSheet, setMaintenanceSheet] = useState<MaintenanceSheetState | null>(null);
  const maintenanceQuery = useMaintenanceQuery();
  const issuesQuery = useIssuesQuery("open");
  const isMaintenanceTabOpen = tab === "maintenance";
  const loadLogs = isMaintenanceTabOpen || isJournalTabOpen;
  const loadReminders = isMaintenanceTabOpen && !isArchived;
  const bmwByName = features.bmw && !!car && isBmw(car);
  const passport = useCarPassportQuery(
    !!car && (isMaintenanceTabOpen || tab === "overview" || tab === "car" || (features.bmw && !bmwByName)),
  );
  const bmw = bmwByName || (features.bmw && !!car && isBmw(car, passport.data?.vin));
  const pilotEnabled = features.pilot && manageCar && !isArchived && car?.pilotEnabled === true;
  const pilot = usePilotQuery(pilotEnabled && (isMaintenanceTabOpen || maintenanceSheet?.kind === "editItem"
    || maintenanceSheet?.kind === "issue" || maintenanceSheet?.kind === "pilot"));
  const pilotBoard = pilotEnabled && pilot.data && (pilot.data.partners.length || pilot.data.requests.length)
    ? pilot.data : undefined;
  const hasServices = pilotBoard?.partners.some((partner) => partner.kind === "service");
  const serviceLogsQuery = useServiceLogsQuery(loadLogs);
  const remindersQuery = useRemindersQuery(loadReminders);

  const maintenanceViewed = Boolean(maintenanceQuery.data) &&
    (isMaintenanceTabOpen || maintenanceSheet?.kind === "editItem");
  useEffect(() => {
    if (maintenanceViewed) carApi.recordRetentionEvent({ event: "maintenance_viewed" });
  }, [carApi, maintenanceViewed]);

  const overdueCount = maintenanceQuery.data?.overdueCount ?? 0;
  const urgentCount = maintenanceQuery.data?.urgentCount ?? 0;
  const openIssuesCount = issuesQuery.data?.items.filter((i) => i.status === "open").length ?? 0;
  const maintenanceBadgeCount = overdueCount > 0 ? overdueCount : urgentCount + openIssuesCount;
  const maintenanceUrgency =
    overdueCount > 0 ? "overdue" : maintenanceBadgeCount > 0 ? "due_soon" : null;
  const connectionIssue =
    isConnectionError(maintenanceQuery.error) ||
    isConnectionError(issuesQuery.error) ||
    (loadLogs && isConnectionError(serviceLogsQuery.error)) ||
    (loadReminders && isConnectionError(remindersQuery.error));

  return useMemo(() => ({
    maintenanceSheet, setMaintenanceSheet, maintenanceQuery, issuesQuery, serviceLogsQuery, remindersQuery,
    passport, bmw, pilotEnabled, pilot, pilotBoard, hasServices, connectionIssue,
    overdueCount, openIssuesCount, maintenanceBadgeCount, maintenanceUrgency,
  }), [
    maintenanceSheet, maintenanceQuery, issuesQuery, serviceLogsQuery, remindersQuery,
    passport, bmw, pilotEnabled, pilot, pilotBoard, hasServices, connectionIssue,
    overdueCount, openIssuesCount, maintenanceBadgeCount, maintenanceUrgency,
  ]);
}
