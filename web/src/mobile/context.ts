import { createContext, createElement, useContext, type ComponentProps, type ReactNode, type RefObject } from "react";
import type { CarNote, ExpenseCategory, ExpenseTemplate, ServiceLog, ServiceZone } from "@shared/types";
import type { ActivationChecklist, GoalActivationProps } from "../components/ProgressiveOnboarding.tsx";
import type { ProfileSection } from "../components/UserProfile.tsx";
import type { ExpenseForms, ExpenseSheetControls } from "../features/expenses/useExpenseForms.ts";
import type { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import type { CarSheetFocus } from "../features/garage/useCarDetails.ts";
import type { useGarageMaintenance } from "../features/maintenance/useGarageMaintenance.ts";
import type { MaintenanceForms } from "../features/maintenance/useMaintenanceForms.ts";
import type { ChecklistAction } from "../lib/onboarding.ts";
import type { WrappedCard } from "../lib/wrapped.ts";
import {
  WorkspaceSessionContext,
  useWorkspaceSession,
  type WorkspaceComposeSource,
  type WorkspaceSession,
} from "../lib/workspace-session.ts";
import type { ComposeKind } from "./draft.ts";

import type { WorkspaceDetail } from "./navigation.ts";

export { useWorkspaceSession };

export type MobilePage = "garage" | "service" | "assistant" | "expenses" | "journal" | "more" | "road" | "market" | "profile";
export type ComposeSource = WorkspaceComposeSource;
export type ServiceTab = "plan" | "history" | "diag";
export type Setting = Exclude<ProfileSection, "garage"> | "goal" | "telegram" | "export" | "backup" | "install";

export interface ServiceTabRequest {
  tab: ServiceTab;
  seq: number;
}

export interface WorkspaceNavigation {
  page: MobilePage;
  detail?: WorkspaceDetail;
  profileRef: (button: HTMLButtonElement | null) => void;
  journalMemory: { period?: string; query?: string; jobsOnly?: boolean };
  journalRevision: number;
  journalOrigin?: MobilePage;
  scrollRef: RefObject<HTMLElement | null>;
  serviceTabRequest: ServiceTabRequest | null;
  selectServiceTab: (tab: ServiceTab) => void;
  navigate: (page: MobilePage) => void;
  back: () => void;
  openHistory: () => void;
  openJournal: (category?: ExpenseCategory) => void;
  openImportedJournal: (month: string) => void;
  openSeasonalTires: () => void;
  openVehicleView: (view: "overview" | "xray" | "diagram", zone: ServiceZone | null) => void;
  openProfile: () => void;
  setting?: Setting;
  openSetting: (setting?: Setting) => void;
  openGarage: () => void;
  openParking: () => void;
  openServiceBook: () => void;
  openComposer: (source?: ComposeSource, kind?: ComposeKind | null) => void;
  openExpense: (tripId?: number) => void;
  openExpenseCategory: (category: ExpenseCategory) => void;
  openExpenseTemplate: (template: ExpenseTemplate) => void;
  openSetup?: () => void;
  openBank?: () => void;
  openCsvImport?: () => void;
  openReceipt?: () => void;
  openLastOrder?: () => void;
  openEstimate?: () => void;
  openSearch: () => void;
  notify: (message: string) => void;
}

export interface WorkspaceFeatures {
  autoOpenMaintenancePlan: boolean;
  billingEnabled: boolean;
  showInstall: boolean;
  canChooseGoal: boolean;
  showGoalPrompt: boolean;
  onboardingChecklist: ComponentProps<typeof ActivationChecklist>;
  journal: ReturnType<typeof useExpenseJournal>;
  expenses: Pick<ExpenseForms, "freshId" | "feedback" | "handleExpenseDeleted" | "handleExpenseSaved" | "handleOpenEditExpense" | "showToast" | "handleQuickTemplateTap" | "pendingQuickTemplateId" | "handleOpenTemplatesSheet">;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  forms: MaintenanceForms;
  sheets: Pick<ExpenseSheetControls, "expenseSheet" | "setExpenseSheet" | "rememberSheetOpener" | "handleCloseSheets"> & {
    anySheetOpen: boolean;
    handleOpenCarSheet: (focus?: CarSheetFocus, resume?: () => void, abandon?: () => void) => void;
    handleOpenCheatSheet: () => void;
    handleOpenNote: (note: CarNote) => void;
    handleOpenQueue: () => void;
    handleOpenServiceBook: (opener: HTMLElement, origin?: "car" | "service") => void;
    handleOpenServiceLog: (log: ServiceLog) => void;
    handleOpenVoice: (mode?: "capture" | "manual") => void;
    handleOpenWrapped: (card: WrappedCard) => void;
  };
  goalActivation: Omit<GoalActivationProps, "onAction" | "compact">;
  runOnboardingAction: (action: ChecklistAction | "manual" | "passport" | "tires") => void;
}

export type MobileWorkspace = WorkspaceSession & WorkspaceNavigation & WorkspaceFeatures;

export const WorkspaceNavigationContext = createContext<WorkspaceNavigation | null>(null);
export const WorkspaceFeaturesContext = createContext<WorkspaceFeatures | null>(null);

export function WorkspaceProvider({
  session,
  navigation,
  features,
  children,
}: {
  session: WorkspaceSession | null;
  navigation: WorkspaceNavigation | null;
  features: WorkspaceFeatures | null;
  children: ReactNode;
}) {
  return createElement(
    WorkspaceSessionContext.Provider,
    { value: session },
    createElement(
      WorkspaceNavigationContext.Provider,
      { value: navigation },
      createElement(WorkspaceFeaturesContext.Provider, { value: features }, children),
    ),
  );
}

export function useWorkspaceNavigationContext(): WorkspaceNavigation {
  const navigation = useContext(WorkspaceNavigationContext);
  if (!navigation) throw new Error("Workspace navigation is required");
  return navigation;
}

export function useWorkspaceFeatures(): WorkspaceFeatures {
  const features = useContext(WorkspaceFeaturesContext);
  if (!features) throw new Error("Workspace features are required");
  return features;
}

export function useMobile(): MobileWorkspace {
  const session = useWorkspaceSession();
  const navigation = useWorkspaceNavigationContext();
  const features = useWorkspaceFeatures();
  return { ...session, ...navigation, ...features };
}
