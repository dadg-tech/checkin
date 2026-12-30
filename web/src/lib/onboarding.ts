import { t } from "./i18n.ts";
import type { CreateServiceLogRequest, OnboardingEventRequest, RetentionEventRequest } from "@shared/types";
import { api } from "./api.ts";
import { generateIdempotencyKey } from "./draft.ts";
import type { GarageDeepLinkAction } from "./garage-link.ts";

export const INTERFACE_TOUR_VERSION = "v1";

export type OnboardingRole = "owner" | "editor" | "guest";

export type AhaActionKey = "receipt" | "last_order" | "bank" | "manual";

export const ACTIVATION_GOALS = [
  "expenses",
  "service",
  "estimates",
  "import",
  "resale",
] as const;

export type ActivationGoal = (typeof ACTIVATION_GOALS)[number];

export interface ActivationGoalState {
  goal: ActivationGoal | null;
  skipped: boolean;
  resumed: boolean;
  unknownHistory: boolean;
}

type PreviousService = { doneDate: string; odometerKm: number | null; title: string };

export type PendingServiceHistory = PreviousService & { maintenanceItemId: number; idempotencyKey: string };

export type MaintenanceSetupSubmission =
  | { createSchedule: () => Promise<{ id: number }>; previousService: PreviousService | null }
  | { history: PendingServiceHistory };

export async function saveMaintenanceSetup(
  submission: MaintenanceSetupSubmission,
  createLog: (request: { body: CreateServiceLogRequest; idempotencyKey: string }) => Promise<unknown>,
  rememberHistory: (history: PendingServiceHistory | null) => void,
): Promise<void> {
  let history: PendingServiceHistory;
  if ("history" in submission) {
    history = submission.history;
  } else {
    const { id } = await submission.createSchedule();
    if (!submission.previousService) return;
    history = { ...submission.previousService, maintenanceItemId: id, idempotencyKey: generateIdempotencyKey() };
    rememberHistory(history);
  }

  const { idempotencyKey, ...body } = history;
  await createLog({ body: { ...body, kind: "service" }, idempotencyKey });
  rememberHistory(null);
}

export type ChecklistAction =
  | "setup"
  | "receipt"
  | "last_order"
  | "bank"
  | "csv_import"
  | "expense"
  | "estimate"
  | "maintenance_plan"
  | "maintenance"
  | "service_book"
  | "passport"
  | "refresh_access";

export interface ActivationGoalActionItem {
  action: ChecklistAction;
  label: string;
  offlineDisabled: boolean;
}

export interface ActivationGoalOption {
  id: ActivationGoal;
  title: string;
  description: string;
  icon: "receipt" | "wrench" | "checklist" | "upload" | "shield";
  primaryAction: ActivationGoalActionItem;
  secondaryActions: ActivationGoalActionItem[];
  unknownHistoryHint?: string;
}

export interface ActivationGoalContext {
  hasExpenses?: boolean;
  role: OnboardingRole;
  isOnline: boolean;
  currency: string;
  unknownHistory?: boolean;
}

export interface ChecklistItem {
  id: string;
  title: string;
  description: string;
  done: boolean;
  actionLabel: string;
  action: ChecklistAction;
}

export interface ActivationChecklistModel {
  role: OnboardingRole;
  title: string;
  subtitle: string;
  items: ChecklistItem[];
  completedCount: number;
  totalCount: number;
  allDone: boolean;
  visible: boolean;
}

export interface InterfaceTourHighlight {
  id: string;
  title: string;
  description: string;
  actionLabel: string;
  action: GarageDeepLinkAction;
}

export const INTERFACE_TOUR_HIGHLIGHTS: readonly InterfaceTourHighlight[] = [
  {
    id: "fast_entry",
    title: t("onboarding.quickExpenseEntry"),
    description: t("onboarding.takeAReceiptPhotoOrUploadAWork"),
    actionLabel: t("onboarding.addFromReceipt"),
    action: "receipt",
  },
  {
    id: "progressive_profile",
    title: t("onboarding.servicePlanAndCarDetails"),
    description: t("onboarding.setUpServiceVINAndTiresInTheir"),
    actionLabel: t("onboarding.openServicePlan"),
    action: "maintenance_plan",
  },
  {
    id: "unified_links",
    title: t("OnboardingSheet.bankStatement"),
    description: t("onboarding.statementFromDevice"),
    actionLabel: t("onboarding.importStatement"),
    action: "bank",
  },
] as const;

export function resolveOnboardingRole(params: {
  manageCar: boolean;
  editor: boolean;
  readOnly: boolean;
  archived: boolean;
}): OnboardingRole {
  if (params.readOnly || params.archived) return "guest";
  if (params.manageCar) return "owner";
  if (params.editor) return "editor";
  return "guest";
}

export function buildActivationChecklist(input: {
  role: OnboardingRole;
  onboardingPending: boolean;
  hasExpenses: boolean;
  hasMaintenance: boolean;
  dismissed: boolean;
}): ActivationChecklistModel {
  if (input.role === "owner") {
    const items: ChecklistItem[] = [
      {
        id: "car_profile",
        title: t("onboarding.setUpCarProfile"),
        description: t("onboarding.enterTheCarNameMileageAndBasicDetails"),
        done: !input.onboardingPending,
        actionLabel: t("onboarding.setUp"),
        action: "setup",
      },
      {
        id: "first_expense",
        title: t("onboarding.addFirstExpense"),
        description: t("onboarding.uploadAReceiptPhotoWorkOrderOrBank"),
        done: input.hasExpenses,
        actionLabel: t("onboarding.add"),
        action: "receipt",
      },
      {
        id: "maintenance_plan",
        title: t("onboarding.setUpServicePlan"),
        description: t("onboarding.scheduleYourNextServiceForReminders"),
        done: input.hasMaintenance,
        actionLabel: t("onboarding.openService"),
        action: "maintenance_plan",
      },
    ];
    const completedCount = items.filter((item) => item.done).length;
    const totalCount = items.length;
    const allDone = completedCount === totalCount;
    return {
      role: "owner",
      title: t("onboarding.getStarted"),
      subtitle: t("onboarding.threeStepsToTrackExpensesAndService"),
      items,
      completedCount,
      totalCount,
      allDone,
      visible: !input.dismissed && !allDone,
    };
  }

  if (input.role === "editor") {
    const items: ChecklistItem[] = [
      {
        id: "first_expense",
        title: t("onboarding.addFirstExpense"),
        description: t("onboarding.logFuelAWashOrAWorkshopVisit"),
        done: input.hasExpenses,
        actionLabel: t("onboarding.add"),
        action: "expense",
      },
      {
        id: "review_maintenance",
        title: t("onboarding.reviewServicePlan"),
        description: t("onboarding.seeUpcomingMaintenanceTasksAndReminders"),
        done: input.hasMaintenance,
        actionLabel: t("onboarding.openService"),
        action: "maintenance",
      },
    ];
    const completedCount = items.filter((item) => item.done).length;
    const totalCount = items.length;
    const allDone = completedCount === totalCount;
    return {
      role: "editor",
      title: t("onboarding.familyCarAccess"),
      subtitle: t("onboarding.addExpensesMileageAndServiceYouCanEdit"),
      items,
      completedCount,
      totalCount,
      allDone,
      visible: !input.dismissed && !allDone,
    };
  }

  return {
    role: "guest",
    title: t("onboarding.readOnlyAccess"),
    subtitle: t("onboarding.viewExpensesHistoryAndServicePlansForThis"),
    items: [],
    completedCount: 0,
    totalCount: 0,
    allDone: false,
    visible: !input.dismissed,
  };
}

export function shouldShowInterfaceTourPrompt(input: {
  userTourVersion?: string;
  onboardingPending: boolean;
  hasPendingOwnedCar: boolean;
  dismissedLocally: boolean;
}): boolean {
  if (input.dismissedLocally) return false;
  if (input.onboardingPending || input.hasPendingOwnedCar) return false;
  return input.userTourVersion !== INTERFACE_TOUR_VERSION;
}

function checklistDismissedKey(userId: number, carId: number): string {
  return `checkin:onboarding:checklist:${userId}:${carId}`;
}

function goalStateKey(userId: number, carId: number): string {
  return `checkin:onboarding:goal:${userId}:${carId}`;
}

function tourBannerDismissedKey(userId: number, version: string): string {
  return `checkin:onboarding:tour:${userId}:${version}`;
}

const DEFAULT_GOAL_STATE: ActivationGoalState = {
  goal: null,
  skipped: false,
  resumed: false,
  unknownHistory: false,
};

function isActivationGoal(value: unknown): value is ActivationGoal {
  return typeof value === "string" && (ACTIVATION_GOALS as readonly string[]).includes(value);
}

export function loadActivationGoalState(userId: number, carId: number): ActivationGoalState {
  try {
    const raw = window.localStorage.getItem(goalStateKey(userId, carId));
    if (!raw) return { ...DEFAULT_GOAL_STATE };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_GOAL_STATE };
    const candidate = parsed as Partial<Record<keyof ActivationGoalState, unknown>>;
    const goal = isActivationGoal(candidate.goal) ? candidate.goal : null;
    const skipped = goal === null && candidate.skipped === true;
    const resumed = goal === null && !skipped && candidate.resumed === true;
    const unknownHistory = candidate.unknownHistory === true;
    return { goal, skipped, resumed, unknownHistory };
  } catch {
    return { ...DEFAULT_GOAL_STATE };
  }
}

export function saveActivationGoalState(
  userId: number,
  carId: number,
  state: ActivationGoalState,
): void {
  try {
    const key = goalStateKey(userId, carId);
    const goal = state.goal;
    const skipped = goal === null && state.skipped;
    const resumed = goal === null && !skipped && state.resumed;
    const normalized: ActivationGoalState = {
      goal,
      skipped,
      resumed,
      unknownHistory: state.unknownHistory,
    };
    if (!normalized.goal && !normalized.skipped && !normalized.resumed && !normalized.unknownHistory) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(normalized));
    }
  } catch {
    // Ignore storage unavailability.
  }
}

export function selectActivationGoal(
  state: ActivationGoalState,
  goal: ActivationGoal,
): ActivationGoalState {
  return { ...state, goal, skipped: false, resumed: false };
}

export function skipActivationGoal(state: ActivationGoalState): ActivationGoalState {
  return { ...state, goal: null, skipped: true, resumed: false };
}

export function resumeActivationGoal(state: ActivationGoalState): ActivationGoalState {
  return state.goal ? state : { ...state, skipped: false, resumed: true };
}

export function setActivationUnknownHistory(
  state: ActivationGoalState,
  unknownHistory: boolean,
): ActivationGoalState {
  return { ...state, unknownHistory };
}

export function shouldShowStandaloneGoalActivation(
  state: ActivationGoalState,
  hasOptions: boolean,
): boolean {
  return hasOptions && (state.skipped || state.resumed || state.goal !== null);
}

export function buildActivationGoalOptions(
  context: ActivationGoalContext,
): ActivationGoalOption[] {
  if (context.role === "guest") return [];
  const isOwner = context.role === "owner";
  const isRub = (context.currency || "RUB") === "RUB";
  const offline = !context.isOnline;
  const unknownHistory = Boolean(context.unknownHistory);

  const expensesSecondary: ActivationGoalActionItem[] = [];
  if (isRub) {
    expensesSecondary.push({
      action: "receipt",
      label: t("onboarding.goalReceiptCta"),
      offlineDisabled: offline,
    });
  }
  if (isOwner && isRub) {
    expensesSecondary.push({
      action: "bank",
      label: t("onboarding.goalBankCta"),
      offlineDisabled: offline,
    });
  }
  if (isOwner) {
    expensesSecondary.push({
      action: "csv_import",
      label: t("onboarding.goalCsvCta"),
      offlineDisabled: offline,
    });
  }

  const options: ActivationGoalOption[] = [
    {
      id: "expenses",
      title: t("onboarding.goalExpensesTitle"),
      description: t("onboarding.goalExpensesDesc"),
      icon: "receipt",
      primaryAction: {
        action: "expense",
        label: context.hasExpenses ? t("R5Account.addExpense") : t("onboarding.goalExpensesCta"),
        offlineDisabled: false,
      },
      secondaryActions: expensesSecondary,
      unknownHistoryHint: unknownHistory ? t("onboarding.goalExpensesUnknownHint") : undefined,
    },
    {
      id: "service",
      title: t("onboarding.goalServiceTitle"),
      description: t("onboarding.goalServiceDesc"),
      icon: "wrench",
      primaryAction: {
        action: "maintenance_plan",
        label: unknownHistory ? t("onboarding.goalServiceUnknownCta") : t("onboarding.goalServiceCta"),
        offlineDisabled: offline,
      },
      secondaryActions: isOwner
        ? [{ action: "last_order", label: t("onboarding.goalWorkOrderCta"), offlineDisabled: offline }]
        : [],
      unknownHistoryHint: unknownHistory ? t("onboarding.goalServiceUnknownHint") : undefined,
    },
    {
      id: "estimates",
      title: t("onboarding.goalEstimatesTitle"),
      description: t("onboarding.goalEstimatesDesc"),
      icon: "checklist",
      primaryAction: {
        action: "estimate",
        label: t("onboarding.goalEstimatesCta"),
        offlineDisabled: offline,
      },
      secondaryActions: isOwner
        ? [{ action: "last_order", label: t("onboarding.goalWorkOrderCta"), offlineDisabled: offline }]
        : [],
      unknownHistoryHint: unknownHistory ? t("onboarding.goalEstimatesUnknownHint") : undefined,
    },
  ];

  if (isOwner) {
    const importSecondary: ActivationGoalActionItem[] = [];
    if (isRub) {
      importSecondary.push({
        action: "csv_import",
        label: t("onboarding.goalCsvCta"),
        offlineDisabled: offline,
      });
    }
    importSecondary.push({
      action: "last_order",
      label: t("onboarding.goalWorkOrderCta"),
      offlineDisabled: offline,
    });
    if (isRub) {
      importSecondary.push({
        action: "receipt",
        label: t("onboarding.goalReceiptCta"),
        offlineDisabled: offline,
      });
    }
    options.push(
      {
        id: "import",
        title: t("onboarding.goalImportTitle"),
        description: t("onboarding.goalImportDesc"),
        icon: "upload",
        primaryAction: isRub
          ? { action: "bank", label: t("onboarding.goalBankCta"), offlineDisabled: offline }
          : { action: "csv_import", label: t("onboarding.goalCsvCta"), offlineDisabled: offline },
        secondaryActions: importSecondary,
        unknownHistoryHint: unknownHistory ? t("onboarding.goalImportUnknownHint") : undefined,
      },
      {
        id: "resale",
        title: t("onboarding.goalResaleTitle"),
        description: t("onboarding.goalResaleDesc"),
        icon: "shield",
        primaryAction: {
          action: "service_book",
          label: t("onboarding.goalResaleCta"),
          offlineDisabled: offline,
        },
        secondaryActions: [
          { action: "passport", label: t("onboarding.goalPassportCta"), offlineDisabled: offline },
          { action: "last_order", label: t("onboarding.goalWorkOrderCta"), offlineDisabled: offline },
        ],
        unknownHistoryHint: unknownHistory ? t("onboarding.goalResaleUnknownHint") : undefined,
      },
    );
  }

  return options;
}

export function resolveSelectedActivationGoal(
  state: ActivationGoalState,
  options: readonly ActivationGoalOption[],
): ActivationGoalOption | null {
  if (!state.goal) return null;
  return options.find((option) => option.id === state.goal) ?? null;
}

export function onboardingEventForGoal(): OnboardingEventRequest {
  // Selecting a goal expresses intent only; concrete action_selected is emitted once on dispatch.
  return { step: "aha_prompt", outcome: "viewed" };
}

export function retentionEventForGoal(goal: ActivationGoal): RetentionEventRequest | null {
  if (goal === "estimates") return { event: "login_goal_estimate" };
  if (goal === "resale") return { event: "login_goal_passport" };
  return null;
}

export function onboardingEventForAction(action: ChecklistAction | "manual"): OnboardingEventRequest | null {
  if (action === "receipt" || action === "last_order" || action === "bank" || action === "manual") {
    return { step: "aha_prompt", outcome: "action_selected", detail: action };
  }
  if (action === "expense") {
    return { step: "aha_prompt", outcome: "action_selected", detail: "manual" };
  }
  if (action === "csv_import" || action === "estimate" || action === "maintenance_plan" || action === "service_book" || action === "passport") {
    return { step: "aha_prompt", outcome: "action_selected", detail: "" };
  }
  return null;
}

export function retentionEventForAction(action: ChecklistAction | "manual"): RetentionEventRequest | null {
  if (action === "estimate") return { event: "login_goal_estimate" };
  if (action === "service_book" || action === "passport") return { event: "login_goal_passport" };
  return null;
}

export function loadChecklistDismissed(userId: number, carId: number): boolean {
  try {
    return window.localStorage.getItem(checklistDismissedKey(userId, carId)) === "1";
  } catch {
    return false;
  }
}

export function saveChecklistDismissed(userId: number, carId: number, dismissed: boolean): void {
  try {
    const key = checklistDismissedKey(userId, carId);
    if (dismissed) {
      window.localStorage.setItem(key, "1");
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage unavailability.
  }
}

export function loadTourBannerDismissed(
  userId: number,
  version: string = INTERFACE_TOUR_VERSION,
): boolean {
  try {
    return window.localStorage.getItem(tourBannerDismissedKey(userId, version)) === "1";
  } catch {
    return false;
  }
}

export function saveTourBannerDismissed(
  userId: number,
  dismissed: boolean,
  version: string = INTERFACE_TOUR_VERSION,
): void {
  try {
    const key = tourBannerDismissedKey(userId, version);
    if (dismissed) {
      window.localStorage.setItem(key, "1");
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage unavailability.
  }
}

export function trackOnboardingEvent(event: OnboardingEventRequest): void {
  void api.recordOnboardingEvent(event).catch(() => {});
}
