import type { MaintenanceItem } from "@shared/types";

interface MaintenanceAccess {
  canAssignMaintenance: boolean;
  editor: boolean;
  userId: number;
}

// Editors complete their own tasks and tasks assigned to them. Other edits stay with the author.
export function canCompleteTask(access: MaintenanceAccess, item: Pick<MaintenanceItem, "createdBy" | "assignedUserId">) {
  if (!access.canAssignMaintenance) return false;
  return !access.editor || item.createdBy?.id === access.userId || item.assignedUserId === access.userId;
}
