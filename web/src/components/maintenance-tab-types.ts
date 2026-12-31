import type { UseQueryResult } from "@tanstack/react-query";
import type {
  CarIssue,
  CarPassport,
  CarResponse,
  IssueListResponse,
  MaintenanceItem,
  MaintenanceKind,
  MaintenanceOverviewResponse,
  NotificationSettings,
  PilotBoard,
  RemindersStatusResponse,
  ServiceLog,
  ServiceLogListResponse,
  ServiceZone,
} from "@shared/types";
import type { ZoneSheetState } from "../lib/service-map.ts";

export interface MaintenanceTabProps {
  car: CarResponse | undefined;
  onZoneSheet: (sheet: ZoneSheetState) => void;
  onParts: (zone: ServiceZone) => void;
  onGuide: (section?: "engine" | "transmission") => void;
  onOpenReceipt: (id: number) => void;
  maintenance: UseQueryResult<MaintenanceOverviewResponse>;
  issues: UseQueryResult<IssueListResponse>;
  logs: UseQueryResult<ServiceLogListResponse>;
  reminders: UseQueryResult<RemindersStatusResponse> | null;
  notifications: NotificationSettings;
  isOffline: boolean;
  pilotBoard?: PilotBoard;
  onOrganize: () => void;
  onOpenOdometer: () => void;
  onOpenTires: () => void;
  onAddItem: (kind: MaintenanceKind) => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onComplete: (item: MaintenanceItem) => void;
  onPostpone: (item: MaintenanceItem) => void;
  onAddIssue: () => void;
  onOpenInspections: () => void;
  onOpenSymptoms: (zone?: ServiceZone, startAdding?: boolean) => void;
  onOpenIssue: (issue: CarIssue) => void;
  onResolve: (issue: CarIssue) => void;
  onOpenServiceLog: (log: ServiceLog) => void;
  onOpenServiceBook: (opener: HTMLElement) => void;
  autoOpenPlan?: boolean;
  defaultUnknownHistory?: boolean;
  passport?: CarPassport;
  passportLoaded?: boolean;
  onOpenLastOrder?: () => void;
  onOpenPassport?: () => void;
  onNotify: (message: string) => void;
}
