import { shouldCommit } from "../lib/gesture.ts";

export type TaskSwipeAction = "done" | "later";
export type TaskRowPhase = "idle" | "folding" | "postponed";

export interface PendingTaskEntry {
  taskId: number;
  action: TaskSwipeAction;
  idempotencyKey: string;
}

export type PendingTaskMap = ReadonlyMap<number, PendingTaskEntry>;

export const TASK_SWIPE_THRESHOLD_PX = 76;
export const TASK_EDGE_GUARD_PX = 24;
export const TASK_UNDO_WINDOW_MS = 5000;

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

export function enqueuePendingTask(
  pending: PendingTaskMap,
  taskId: number,
  action: TaskSwipeAction,
  createKey: () => string,
): { pending: PendingTaskMap; entry: PendingTaskEntry; deduped: boolean } {
  const existing = pending.get(taskId);
  if (existing) return { pending, entry: existing, deduped: true };
  const entry: PendingTaskEntry = { taskId, action, idempotencyKey: createKey() };
  const next = new Map(pending);
  next.set(taskId, entry);
  return { pending: next, entry, deduped: false };
}

export function claimPendingTask(
  pending: PendingTaskMap,
  taskId: number,
): { pending: PendingTaskMap; entry: PendingTaskEntry | null } {
  const entry = pending.get(taskId);
  if (!entry) return { pending, entry: null };
  const next = new Map(pending);
  next.delete(taskId);
  return { pending: next, entry };
}

export function cancelPendingTask(
  pending: PendingTaskMap,
  taskId: number,
): { pending: PendingTaskMap; entry: PendingTaskEntry | null } {
  return claimPendingTask(pending, taskId);
}

export function flushPendingTasks(pending: PendingTaskMap): PendingTaskEntry[] {
  return [...pending.values()];
}

export function pendingTaskPhase(entry: PendingTaskEntry | undefined): TaskRowPhase {
  if (!entry) return "idle";
  return entry.action === "done" ? "folding" : "postponed";
}
