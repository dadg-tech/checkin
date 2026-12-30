import "./MaintenanceTab.css";
import { useOptionalWorkspaceSession } from "../lib/workspace-session.ts";
import { useEffect, useRef } from "react";
import { useGarageAccess } from "../lib/garage-access.tsx";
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

export function MaintenanceTab(props: MaintenanceTabProps) {
  const compact = useOptionalWorkspaceSession()?.platform === "mobile";
  const [view, setView] = useTabFilter("maintenanceView", "plan");
  const { canWriteNonFuel } = useGarageAccess();
  const issuesButton = useRef<HTMLButtonElement>(null);
  const items = props.maintenance.data?.items ?? [];
  const planCount = items.filter((item) => item.status === "overdue" || item.status === "due_soon").length;
  let openIssueCount = 0;
  let highIssueCount = 0;
  for (const issue of props.issues.data?.items ?? []) {
    if (issue.status === "open") {
      openIssueCount++;
      if (issue.severity === "high") highIssueCount++;
    }
  }

  useEffect(() => {
    if (props.autoOpenPlan) {
      setView("plan");
    }
  }, [props.autoOpenPlan, setView]);

  return (
    <div className="maintenance-tab" data-view={view}>
      <div className="mini-seg" role="group" aria-label={t("MaintenanceTab.serviceSection")}>
        <button type="button" aria-pressed={view === "plan"} onClick={() => setView("plan")}>
          {compact ? t("MaintenanceTab.serviceSchedule") : t("MaintenanceTab.plan")}
          {planCount > 0 ? <span className="maintenance-seg-count tnum" aria-hidden="true">{countLabel(planCount)}</span> : null}
        </button>
        <button ref={issuesButton} type="button" aria-pressed={view === "issues"} onClick={() => setView("issues")}>
          {t("MaintenanceTab.issues")}
          {openIssueCount > 0 ? <span className="maintenance-seg-count tnum" aria-hidden="true">{countLabel(openIssueCount)}</span> : null}
        </button>
        <button type="button" aria-pressed={view === "history"} onClick={() => setView("history")}>
          {t("MaintenanceTab.history")}
        </button>
      </div>
      {props.isOffline && canWriteNonFuel && !props.car?.archivedAt && view !== "history" && (
        <p className="maintenance-meta" role="status">{t("MaintenanceTab.connectToUpdateService")}</p>
      )}
      {view === "plan" ? <MaintenancePlanView {...props} highIssueCount={highIssueCount} onShowIssues={() => {
        setView("issues");
        issuesButton.current?.focus({ preventScroll: true });
      }} />
        : view === "issues" ? <MaintenanceIssuesView {...props} /> : <MaintenanceHistoryView {...props} />}
    </div>
  );
}
