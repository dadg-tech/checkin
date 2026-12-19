import { useGarageAccess } from "../../lib/garage-access.tsx";
import { useIssuesQuery, useMaintenanceQuery, usePartsQuery } from "../../lib/queries.ts";

// A linked issue can also move its maintenance deadline. Both records
// must be editable when saving an estimate or confirming the visit.
export function useVisitTargets() {
  const { canChangeRecord, manageCar } = useGarageAccess();
  const calendar = useMaintenanceQuery();
  const open = useIssuesQuery("open");
  const parts = usePartsQuery();
  const items = (calendar.data?.items ?? []).filter(item => item.kind === "service" && canChangeRecord(item.createdBy));
  const issues = (open.data?.items ?? []).filter(issue => issue.status === "open" && canChangeRecord(issue.createdBy)
    && (issue.maintenanceItemId === null || items.some(item => item.id === issue.maintenanceItemId)));
  const history = manageCar ? parts.data?.items ?? [] : undefined;
  return { calendar, open, parts, items, issues, history };
}
