import type { MaintenanceItem, UpdateMaintenanceItemRequest } from "@shared/types";
import { shouldCommit } from "../lib/gesture.ts";

export type TaskSwipeAction = "done" | "later";
export type TaskRowPhase = "idle" | "folding" | "completed" | "postponed";

export const TASK_SWIPE_THRESHOLD_PX = 76;
export const TASK_EDGE_GUARD_PX = 24;

export function isEdgeBlocked(clientX: number, viewportWidth: number): boolean {
  return clientX < TASK_EDGE_GUARD_PX || clientX > viewportWidth - TASK_EDGE_GUARD_PX;
}

export function resolveTaskSwipe(
  dx: number,
  velocityX: number,
  threshold = TASK_SWIPE_THRESHOLD_PX,
): TaskSwipeAction | null {
  if (dx === 0) return null;
  const speed = velocityX * Math.sign(dx);
  if (!shouldCommit(Math.abs(dx), speed, threshold)) return null;
  return dx > 0 ? "done" : "later";
}

export function buildMaintenanceRestoreBody(
  task: Pick<MaintenanceItem, "dueDate" | "dueOdometerKm">,
): UpdateMaintenanceItemRequest {
  return { dueDate: task.dueDate, dueOdometerKm: task.dueOdometerKm };
}
