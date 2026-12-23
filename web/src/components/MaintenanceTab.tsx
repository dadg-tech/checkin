import { useEffect } from "react";
import { t } from "../lib/i18n.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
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
import { countLabel } from "../features/maintenance/tab/MaintenanceTabShared.tsx";
import { MaintenancePlanView } from "../features/maintenance/tab/MaintenancePlanView.tsx";
import { MaintenanceIssuesView } from "../features/maintenance/tab/MaintenanceIssuesView.tsx";
import { MaintenanceHistoryView } from "../features/maintenance/tab/MaintenanceHistoryView.tsx";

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
  onAddItem: (kind: MaintenanceKind) => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onComplete: (item: MaintenanceItem) => void;
  onPostpone: (item: MaintenanceItem) => void;
  onAddIssue: () => void;
  onOpenInspections: () => void;
  onOpenSymptoms: () => void;
  onOpenIssue: (issue: CarIssue) => void;
  onResolve: (issue: CarIssue) => void;
  onOpenServiceLog: (log: ServiceLog) => void;
  onOpenServiceBook: (opener: HTMLElement) => void;
  autoOpenPlan?: boolean;
  passport?: CarPassport;
  passportLoaded?: boolean;
  onOpenLastOrder?: () => void;
  onOpenPassport?: () => void;
  onNotify: (message: string) => void;
}

export function MaintenanceTab(props: MaintenanceTabProps) {
  const [view, setView] = useTabFilter("maintenanceView", "plan");
  const items = props.maintenance.data?.items ?? [];
  const planCount = items.filter((item) => item.status === "overdue" || item.status === "due_soon").length;
  const openIssueCount = props.issues.data?.items.filter((issue) => issue.status === "open").length ?? 0;

  useEffect(() => {
    if (props.autoOpenPlan) {
      setView("plan");
    }
  }, [props.autoOpenPlan, setView]);

  return (
    <div className="maintenance-tab" data-view={view}>
      <div className="mini-seg" role="group" aria-label={t("MaintenanceTab.serviceSection")}>
        <button type="button" aria-pressed={view === "plan"} onClick={() => setView("plan")}>
          {t("MaintenanceTab.plan")}
          {planCount > 0 ? <span className="maintenance-seg-count tnum" aria-hidden="true">{countLabel(planCount)}</span> : null}
        </button>
        <button type="button" aria-pressed={view === "issues"} onClick={() => setView("issues")}>
          {t("MaintenanceTab.issues")}
          {openIssueCount > 0 ? <span className="maintenance-seg-count tnum" aria-hidden="true">{countLabel(openIssueCount)}</span> : null}
        </button>
        <button type="button" aria-pressed={view === "history"} onClick={() => setView("history")}>
          {t("MaintenanceTab.history")}
        </button>
      </div>
      {view === "plan" ? <MaintenancePlanView {...props} /> : view === "issues" ? <MaintenanceIssuesView {...props} /> : <MaintenanceHistoryView {...props} />}
    </div>
  );
}
