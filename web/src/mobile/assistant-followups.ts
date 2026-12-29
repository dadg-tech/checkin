import type { GarageAnswer } from "../lib/assistant.ts";

export type FollowUpKey = "maintenance" | "annual" | "mileage" | "costEstimate";

export interface FollowUpSources {
  expenses: string;
  maintenanceSchedule: string;
  nextItemsPrefix: string;
  maintenancePlan: string;
}

/** Context-aware follow-up chips for an assistant answer. */
export function followUpKeys(
  answer: Pick<GarageAnswer, "source" | "estimateText">,
  sources: FollowUpSources,
): FollowUpKey[] {
  if (answer.estimateText != null) return [];
  const { source } = answer;
  if (source.startsWith(sources.expenses)) return ["maintenance", "mileage"];
  if (
    source === sources.maintenanceSchedule ||
    source.startsWith(sources.nextItemsPrefix) ||
    source === sources.maintenancePlan
  ) {
    return ["costEstimate", "annual"];
  }
  return ["maintenance", "annual"];
}
