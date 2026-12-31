import "../../components/MaintenanceTab.css";
import { useOptionalWorkspaceSession } from "../../lib/workspace-session.ts";
import { useEffect, useRef } from "react";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { t } from "../../lib/i18n.ts";
import { useTabFilter } from "../../lib/tab-memory.ts";
import type { MaintenanceTabProps } from "../../components/maintenance-tab-types.ts";
import { countLabel } from "./tab/MaintenanceTabShared.tsx";
import { MaintenancePlanView } from "./tab/MaintenancePlanView.tsx";
import { MaintenanceIssuesView } from "./tab/MaintenanceIssuesView.tsx";
import { MaintenanceHistoryView } from "./tab/MaintenanceHistoryView.tsx";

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
