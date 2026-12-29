import { createContext, useContext, type RefObject } from "react";
import type { CarOption, CarResponse, ExpenseCategory, ExpenseTemplate, ServiceZone, User } from "@shared/types";
import type { GoalActivationProps } from "../components/ProgressiveOnboarding.tsx";
import type { ExpenseForms } from "../features/expenses/useExpenseForms.ts";
import type { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import type { GarageSheetsState } from "../features/garage/useGarageSheets.ts";
import type { useGarageMaintenance } from "../features/maintenance/useGarageMaintenance.ts";
import type { MaintenanceForms } from "../features/maintenance/useMaintenanceForms.ts";
import type { ChecklistAction } from "../lib/onboarding.ts";
import type { ThemePreference } from "../lib/theme.ts";
import type { ComposeKind } from "./draft.ts";

export type MobilePage = "garage" | "service" | "assistant" | "expenses" | "journal" | "more" | "road" | "market" | "profile";
export type ComposeSource = "text" | "voice" | "camera" | "file";
export type ToolsPage = "overview" | "expenses" | "journal" | "maintenance";

export interface MobileWorkspace {
  platform: "mobile" | "desktop" | "mac";
  page: MobilePage;
  profileRef: (button: HTMLButtonElement | null) => void;
  journalMemory: { period?: string; query?: string };
  journalRevision: number;
  journalOrigin?: MobilePage;
  car: CarResponse;
  selectedCar: CarOption;
  user: User;
  isOnline: boolean;
  inMiniApp: boolean;
  readOnly: boolean;
  manageCar: boolean;
  isArchived: boolean;
  themePref: ThemePreference;
  onChangeTheme: (theme: ThemePreference) => void;
  scrollRef: RefObject<HTMLElement | null>;
  journal: ReturnType<typeof useExpenseJournal>;
  expenses: Pick<ExpenseForms, "freshId" | "feedback" | "handleExpenseDeleted" | "handleExpenseSaved" | "handleOpenEditExpense">;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  forms: MaintenanceForms;
  sheets: GarageSheetsState;
  goalActivation: Omit<GoalActivationProps, "onAction" | "compact">;
  runOnboardingAction: (action: ChecklistAction | "manual" | "passport" | "tires") => void;
  navigate: (page: MobilePage) => void;
  back: () => void;
  openHistory: () => void;
  openJournal: (category?: ExpenseCategory) => void;
  openTools: (section: ToolsPage) => void;
  openVehicleView: (view: "xray" | "diagram", zone: ServiceZone | null) => void;
  openProfile: () => void;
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

export const MobileContext = createContext<MobileWorkspace | null>(null);

export function useMobile() {
  const mobile = useContext(MobileContext);
  if (!mobile) throw new Error("Mobile workspace is required");
  return mobile;
}
