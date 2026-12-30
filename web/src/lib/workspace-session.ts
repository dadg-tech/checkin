import { createContext, useContext } from "react";
import type { CarOption, CarResponse, User } from "@shared/types";
import type { ThemePreference } from "./theme.ts";

export type WorkspacePlatform = "mobile" | "desktop" | "mac";
export type WorkspaceComposeSource = "text" | "voice" | "camera" | "file";

export interface WorkspaceSession {
  platform: WorkspacePlatform;
  car: CarResponse;
  selectedCar: CarOption;
  user: User;
  demoGarage: boolean;
  isOnline: boolean;
  inMiniApp: boolean;
  readOnly: boolean;
  canAddExpense: boolean;
  manageCar: boolean;
  isArchived: boolean;
  themePref: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => void;
  openComposer: (source?: WorkspaceComposeSource) => void;
}

export const WorkspaceSessionContext = createContext<WorkspaceSession | null>(null);

export function useOptionalWorkspaceSession(): WorkspaceSession | null {
  return useContext(WorkspaceSessionContext);
}

export function useWorkspaceSession(): WorkspaceSession {
  const session = useContext(WorkspaceSessionContext);
  if (!session) throw new Error("Workspace session is required");
  return session;
}
