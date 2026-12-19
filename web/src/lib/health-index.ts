import type { CarIssue, MaintenanceItem, MaintenanceOverviewResponse } from "@shared/types";
import { daysSinceIsoDate } from "./date.ts";

export const servicePoints = { overdue: 20, due_soon: 5, ok: 0 };
export const issuePoints = { high: 35, medium: 15, low: 5 };

type Factor = { points: number } & (
  | { kind: "issue"; issue: CarIssue }
  | { kind: "service"; item: MaintenanceItem }
);

export function healthIndex(
  overview: Pick<MaintenanceOverviewResponse, "items" | "odometerKm" | "odometerUpdatedAt">,
  issues: CarIssue[],
  today: string,
) {
  const planned = overview.items.filter((item) =>
    item.kind === "service" && (item.dueDate !== null || item.dueOdometerKm !== null));
  const open = issues.filter((issue) => issue.status === "open");
  if (!planned.length && !open.length) return null;

  if (!planned.length) return { missing: "schedule" } as const;
  if (planned.some((item) => item.dueOdometerKm !== null)) {
    const age = daysSinceIsoDate(overview.odometerUpdatedAt, today);
    if (!overview.odometerKm || age === null || age < 0 || age >= 30) return { missing: "reading" } as const;
  }

  // Failed inspections already create issues. Never deduct separately for the checklist.
  const factors: Factor[] = [];
  const linked = new Map<number, number>();
  for (const issue of open) {
    const points = issuePoints[issue.severity];
    factors.push({ kind: "issue", issue, points });
    const id = issue.maintenanceItemId;
    if (id !== null) linked.set(id, (linked.get(id) ?? 0) + points);
  }
  for (const item of planned) {
    // Count the larger of the deadline deduction and the combined linked issues.
    const points = servicePoints[item.status] - (linked.get(item.id) ?? 0);
    if (points > 0) factors.push({ kind: "service", item, points });
  }
  factors.sort((a, b) => b.points - a.points);
  const total = factors.reduce((sum, factor) => sum + factor.points, 0);
  const score = Math.max(0, 100 - total);
  const deadlines = new Map(planned.map(item => [item.id, servicePoints[item.status]]));
  const explained = factors.map(factor => {
    // Resolving one issue can expose a previously covered task penalty.
    const id = factor.kind === "issue" ? factor.issue.maintenanceItemId : null;
    const removed = id == null ? factor.points : Math.min(
      factor.points, Math.max(0, (linked.get(id) ?? 0) - (deadlines.get(id) ?? 0)),
    );
    return { ...factor, gain: Math.max(0, 100 - total + removed) - score };
  });
  return { score, factors: explained, planned: planned.length, open: open.length, total };
}
