import { displayCarName } from "./car-name.ts";
import { createContext, useContext, type ReactNode } from "react";
import type { CarOption, RecordAuthor, SessionAccess } from "@shared/types";

export function accountReadOnly(access?: SessionAccess) {
  return access?.read_only ?? (access?.status === "read_only");
}

interface GarageAccessValue {
  readOnly: boolean;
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
  return {
    ...value,
    canChangeRecord(author?: RecordAuthor | null) {
      if (value.readOnly) return false;
      if (!value.editor) return true;
      return author?.id === value.userId;
    },
  };
}

export function carAccessState(car: CarOption | undefined, accountReadOnly: boolean): Pick<GarageAccessValue, "readOnly" | "manageCar" | "editor"> {
  if (!car) {
    return { readOnly: accountReadOnly, manageCar: !accountReadOnly, editor: false };
  }
  const editor = car.accessRole === "editor";
  // Family permissions depend on the owner of the selected car.
  const writesAllowed = car.archivedAt === null && (editor || !accountReadOnly) && car.writesAllowed !== false;
  return {
    readOnly: !writesAllowed,
    manageCar: !editor && writesAllowed,
    editor,
  };
}

export function carChoiceLabel(car: CarOption) {
  if (car.accessRole === "editor" && car.ownerDisplayName) {
    return `${displayCarName(car.name)} · ${car.ownerDisplayName}`;
  }
  return displayCarName(car.name);
}
