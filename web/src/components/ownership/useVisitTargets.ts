import { useMemo } from "react";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { useIssuesQuery, useMaintenanceQuery, usePartsQuery } from "../../lib/queries.ts";

// A linked issue can also move its maintenance deadline. Both records
// must be editable when saving an estimate or confirming the visit.
export function useVisitTargets() {
  const { canChangeRecord, manageCar } = useGarageAccess();
  const calendar = useMaintenanceQuery();
  const open = useIssuesQuery("open");
  const parts = usePartsQuery();
  const items = useMemo(
    () => (calendar.data?.items ?? []).filter(item => item.kind === "service" && canChangeRecord(item.createdBy)),
    [calendar.data?.items, canChangeRecord],
  );
  const issues = useMemo(
    () => (open.data?.items ?? []).filter(issue => issue.status === "open" && canChangeRecord(issue.createdBy)
      && (issue.maintenanceItemId === null || items.some(item => item.id === issue.maintenanceItemId))),
    [open.data?.items, canChangeRecord, items],
  );
  const history = useMemo(
    () => (manageCar ? parts.data?.items ?? [] : undefined),
    [manageCar, parts.data?.items],
  );
  return { calendar, open, parts, items, issues, history };
}
