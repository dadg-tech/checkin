import { displayCarName } from "./car-name.ts";
import { createContext, useCallback, useContext, type ReactNode } from "react";
import type { CarOption, ExpenseCategory, MaintenanceItem, RecordAuthor, SessionAccess } from "@shared/types";
import { canCompleteTask } from "./maintenance-permissions.ts";

export function accountReadOnly(access?: SessionAccess) {
  return access?.read_only ?? (access?.status === "read_only");
}

interface GarageAccessValue {
  readOnly: boolean;
  /** Read-only access except for the member's own fuel expenses. */
  fuelOnly: boolean;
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
  fuelOnly: false,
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
  const canWriteNonFuel = !value.readOnly && (value.manageCar || value.editor);
  const canAssignMaintenance = canWriteNonFuel;
  const { readOnly, fuelOnly, manageCar, editor, userId } = value;
  const canCompleteMaintenance = useCallback(
    (item: MaintenanceItem) => canCompleteTask({ canAssignMaintenance, editor, userId }, item),
    [canAssignMaintenance, editor, userId],
  );
  const canChangeRecord = useCallback(
    (author?: RecordAuthor | null) => {
      if (readOnly) return false;
      if (manageCar) return true;
      return author?.id === userId;
    },
    [readOnly, manageCar, userId],
  );
  const canChangeExpense = useCallback(
    (expense: { category: ExpenseCategory; createdBy?: RecordAuthor | null }) =>
      canChangeRecord(expense.createdBy) ||
      (fuelOnly && expense.category === "fuel" && expense.createdBy?.id === userId),
    [canChangeRecord, fuelOnly, userId],
  );
  return {
    ...value,
    canAddExpense: !readOnly || fuelOnly,
    canChangeExpense,
    canWriteNonFuel,
    canAssignMaintenance,
    canCompleteMaintenance,
    canChangeRecord,
  };
}

export function carAccessState(car: CarOption | undefined, accountReadOnly: boolean): Pick<GarageAccessValue, "readOnly" | "fuelOnly" | "manageCar" | "editor" | "canWriteSavedPlaces"> {
  if (!car) {
    return { readOnly: accountReadOnly, fuelOnly: false, manageCar: !accountReadOnly, editor: false, canWriteSavedPlaces: false };
  }
  const owner = car.accessRole === "owner";
  const editor = car.accessRole === "editor";
  const fuelOnly = car.accessRole === "fuel_only";
  const viewer = car.accessRole === "viewer";
  // Family permissions depend on the owner of the selected car.
  const carWritable = !viewer && car.archivedAt === null && car.writesAllowed !== false;
  const recordsWritable = carWritable && (editor || (owner && !accountReadOnly));
  return {
    readOnly: !recordsWritable,
    fuelOnly: fuelOnly && carWritable && !accountReadOnly,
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
