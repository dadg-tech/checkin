import { displayCarName } from "./car-name.ts";
import { createContext, useCallback, useContext, type ReactNode } from "react";
import type { CarOption, MaintenanceItem, RecordAuthor, SessionAccess } from "@shared/types";
import { canCompleteTask } from "./maintenance-permissions.ts";

export function accountReadOnly(access?: SessionAccess) {
  return access?.read_only ?? (access?.status === "read_only");
}

interface GarageAccessValue {
  readOnly: boolean;
  canWriteSavedPlaces: boolean;
  manageCar: boolean;
  editor: boolean;
  userId: number;
  canSubscribe: boolean;
  invitationsEnabled: boolean;
  onRefresh: () => void;
  refreshing: boolean;
  refreshMessage?: string;
  onDismissCheckoutError?: () => void;
}

const GarageAccessContext = createContext<GarageAccessValue>({
  readOnly: false,
  canWriteSavedPlaces: true,
  manageCar: true,
  editor: false,
  userId: 0,
  canSubscribe: false,
  invitationsEnabled: false,
  onRefresh: () => {},
  refreshing: false,
});

export function GarageAccessProvider({ value, children }: { value: GarageAccessValue; children: ReactNode }) {
  return <GarageAccessContext.Provider value={value}>{children}</GarageAccessContext.Provider>;
}

export function useGarageAccess() {
  const value = useContext(GarageAccessContext);
  const canAssignMaintenance = !value.readOnly && (value.manageCar || value.editor);
  const { readOnly, editor, userId } = value;
  const canCompleteMaintenance = useCallback(
    (item: MaintenanceItem) => canCompleteTask({ canAssignMaintenance, editor, userId }, item),
    [canAssignMaintenance, editor, userId],
  );
  const canChangeRecord = useCallback(
    (author?: RecordAuthor | null) => {
      if (readOnly) return false;
      if (!editor) return true;
      return author?.id === userId;
    },
    [readOnly, editor, userId],
  );
  return {
    ...value,
    canAssignMaintenance,
    canCompleteMaintenance,
    canChangeRecord,
  };
}

export function carAccessState(car: CarOption | undefined, accountReadOnly: boolean): Pick<GarageAccessValue, "readOnly" | "manageCar" | "editor" | "canWriteSavedPlaces"> {
  if (!car) {
    return { readOnly: accountReadOnly, manageCar: !accountReadOnly, editor: false, canWriteSavedPlaces: false };
  }
  const owner = car.accessRole === "owner";
  const editor = car.accessRole === "editor";
  const fuelOnly = car.accessRole === "fuel_only";
  const viewer = car.accessRole === "viewer";
  // Family permissions depend on the owner of the selected car.
  const carWritable = !viewer && car.archivedAt === null && car.writesAllowed !== false;
  const recordsWritable = carWritable && (editor || ((owner || fuelOnly) && !accountReadOnly));
  return {
    readOnly: !recordsWritable,
    manageCar: owner && recordsWritable,
    editor,
    canWriteSavedPlaces: carWritable && (editor || fuelOnly || (owner && !accountReadOnly)),
  };
}

export function carChoiceLabel(car: CarOption) {
  if (car.accessRole !== "owner" && car.ownerDisplayName) {
    return `${displayCarName(car.name)} · ${car.ownerDisplayName}`;
  }
  return displayCarName(car.name);
}
