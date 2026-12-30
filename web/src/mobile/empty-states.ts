import type { CreateMaintenanceItemRequest, ExpenseCategory, ExpenseTemplate } from "@shared/types";
import { isValidIsoDate } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import type { OnboardingRole } from "../lib/onboarding.ts";

export type HomeStatusKind = "offline" | "error" | "loading" | null;
export type HomeEmptyKind = "first_write" | "first_readonly" | "empty_month" | null;

export interface HomeEmptyStateInput {
  isOnline: boolean;
  canWrite: boolean;
  hasMonth: boolean;
  monthHasEntries: boolean;
  hasHistory: boolean;
  hasQueuedEntries: boolean;
  allFirstUseLoaded: boolean;
  hasMissingData: boolean;
  hasRetryableError: boolean;
  hasLoading: boolean;
  hasPausedOffline: boolean;
}

export interface HomeEmptyState {
  status: HomeStatusKind;
  empty: HomeEmptyKind;
  effectiveHistory: boolean;
}

export function resolveHomeEmptyState(input: HomeEmptyStateInput): HomeEmptyState {
  let status: HomeStatusKind = null;
  if (input.hasMissingData && (!input.isOnline || input.hasPausedOffline)) {
    status = "offline";
  } else if (input.hasRetryableError) {
    status = "error";
  } else if (input.hasLoading) {
    status = "loading";
  }

  const effectiveHistory = input.hasHistory || input.hasQueuedEntries;
  let empty: HomeEmptyKind = null;
  if (input.hasMonth && !effectiveHistory && input.allFirstUseLoaded) {
    empty = input.canWrite ? "first_write" : "first_readonly";
  } else if (input.hasMonth && !input.monthHasEntries && effectiveHistory) {
    empty = "empty_month";
  }

  return { status, empty, effectiveHistory };
}

export type ServiceEmptyKind =
  | "error"
  | "loading"
  | "offline_unavailable"
  | "offline_empty"
  | "readonly"
  | "actionable";

export interface ServiceEmptyStateInput {
  hasData: boolean;
  isPending: boolean;
  isError: boolean;
  isPaused?: boolean;
  isOnline: boolean;
  canWrite: boolean;
}

export function resolveServiceEmptyState(input: ServiceEmptyStateInput): ServiceEmptyKind {
  if (input.isError && !input.hasData) return "error";
  if (!input.hasData && (!input.isOnline || input.isPaused)) return "offline_unavailable";
  if (input.isPending || !input.hasData) return "loading";
  if (!input.canWrite) return "readonly";
  if (!input.isOnline) return "offline_empty";
  return "actionable";
}

export interface ServicePlanTemplate {
  id: "oil_change" | "scheduled_service" | "seasonal_tires" | "brakes_check";
  title: string;
  intervalMonths: number;
  intervalKm: number | null;
}

export type ServicePlanPeriod = "once" | "km" | "months" | "both";

export interface ServicePlanPreset {
  title: string;
  period: ServicePlanPeriod;
  months: string;
  km: string;
  unknownHistory: boolean;
}

export function buildServicePlanPreset(
  template: ServicePlanTemplate,
  carOdometerKm: number,
  unknownHistory: boolean,
): ServicePlanPreset {
  const useMileage = template.intervalKm !== null && carOdometerKm > 0;
  return {
    title: template.title,
    period: useMileage ? "both" : "months",
    months: String(template.intervalMonths),
    km: template.intervalKm !== null ? String(template.intervalKm) : "",
    unknownHistory,
  };
}

export interface ServicePlanSubmissionInput {
  title: string;
  isEdit: boolean;
  period: ServicePlanPeriod;
  months: string;
  km: string;
  unknownHistory: boolean;
  dueDate: string;
  carOdometerKm: number;
}

export type ServicePlanSubmissionResult =
  | { ok: true; body: CreateMaintenanceItemRequest }
  | { ok: false; error: string };

export function buildServicePlanSubmission(
  input: ServicePlanSubmissionInput,
): ServicePlanSubmissionResult {
  const title = input.title.trim();
  if (!title) {
    return { ok: false, error: t("ServicePlan.name") };
  }
  const body: CreateMaintenanceItemRequest = { kind: "service", title };
  if (input.isEdit) {
    return { ok: true, body };
  }

  const usesCalendar = input.period === "months" || input.period === "both";
  const usesMileage = input.period === "km" || input.period === "both";

  if (usesMileage) {
    if (input.carOdometerKm <= 0) {
      return { ok: false, error: t("ServicePlan.recordTheCarSOdometerInTheGarage") };
    }
    const parsedKm = /^\d+$/.test(input.km.trim()) ? Number(input.km.trim()) : NaN;
    if (!Number.isInteger(parsedKm) || parsedKm < 100 || parsedKm > 500_000) {
      return { ok: false, error: t("ServicePlan.invalidKm", { min: formatOdometerKm(100), max: formatOdometerKm(500_000) }) };
    }
    body.intervalKm = parsedKm;
  }

  if (usesCalendar) {
    const parsedMonths = /^\d+$/.test(input.months.trim()) ? Number(input.months.trim()) : NaN;
    if (!Number.isInteger(parsedMonths) || parsedMonths < 1 || parsedMonths > 120) {
      return { ok: false, error: t("ServicePlan.invalidMonths") };
    }
    body.intervalMonths = parsedMonths;
    if (input.unknownHistory && input.dueDate && isValidIsoDate(input.dueDate)) {
      body.dueDate = input.dueDate;
    }
  }

  if (input.period === "once") {
    if (input.dueDate) {
      if (!isValidIsoDate(input.dueDate)) return { ok: false, error: t("empty-states.checkTheDate") };
      body.dueDate = input.dueDate;
    } else {
      body.unscheduled = true;
    }
  }

  return { ok: true, body };
}

export function getServicePlanTemplates(): readonly ServicePlanTemplate[] {
  return [
    {
      id: "oil_change",
      title: t("Service.templateOilChange"),
      intervalMonths: 12,
      intervalKm: 10_000,
    },
    {
      id: "scheduled_service",
      title: t("Service.templateScheduledService"),
      intervalMonths: 12,
      intervalKm: 15_000,
    },
    {
      id: "seasonal_tires",
      title: t("Service.templateSeasonalTires"),
      intervalMonths: 6,
      intervalKm: null,
    },
    {
      id: "brakes_check",
      title: t("Service.templateBrakesCheck"),
      intervalMonths: 12,
      intervalKm: 20_000,
    },
  ];
}

export interface ServiceEmptyActions {
  canAddTask: boolean;
  canRecordWork: boolean;
  canUploadWorkOrder: boolean;
  canCheckEstimate: boolean;
}

export function resolveServiceEmptyActions(params: {
  role: OnboardingRole;
  isOnline: boolean;
}): ServiceEmptyActions {
  const canWriteOnline = params.role !== "guest" && params.isOnline;
  return {
    canAddTask: canWriteOnline,
    canRecordWork: canWriteOnline,
    canUploadWorkOrder: params.role === "owner" && params.isOnline,
    canCheckEstimate: canWriteOnline,
  };
}

export type ExpensesEmptyKind =
  | "offline"
  | "error"
  | "loading"
  | "readonly"
  | "empty_month"
  | "first_run"
  | null;

export interface ExpensesEmptyStateInput {
  hasSummary: boolean;
  entryCount: number;
  hasRecentExpenses: boolean;
  isError: boolean;
  isPaused: boolean;
  isOnline: boolean;
  canWrite: boolean;
  hasHistory: boolean;
}

export function resolveExpensesEmptyState(input: ExpensesEmptyStateInput): ExpensesEmptyKind {
  if (!input.hasSummary) {
    if (!input.isOnline || input.isPaused) return "offline";
    if (input.isError) return "error";
    return "loading";
  }
  if (input.entryCount > 0 || input.hasRecentExpenses) {
    return null;
  }
  if (!input.canWrite) return "readonly";
  return input.hasHistory ? "empty_month" : "first_run";
}

export interface ExpensesEmptyActions {
  canUseTemplates: boolean;
  canUseReceipt: boolean;
  canImportBank: boolean;
  canImportCsv: boolean;
  canUploadWorkOrder: boolean;
}

export function resolveExpensesEmptyActions(params: {
  role: OnboardingRole;
  isOnline: boolean;
  currency: string;
}): ExpensesEmptyActions {
  const writable = params.role !== "guest";
  const isOwner = params.role === "owner";
  const isRub = (params.currency || "RUB") === "RUB";
  return {
    canUseTemplates: writable,
    canUseReceipt: writable && params.isOnline && isRub,
    canImportBank: isOwner && params.isOnline && isRub,
    canImportCsv: isOwner && params.isOnline,
    canUploadWorkOrder: isOwner && params.isOnline,
  };
}

export interface StarterExpenseTemplate {
  id: string;
  label: string;
  category: ExpenseCategory;
  template?: ExpenseTemplate;
}

export function buildEmptyExpenseTemplates(
  saved: readonly ExpenseTemplate[] | undefined,
): StarterExpenseTemplate[] {
  if (saved && saved.length > 0) {
    return saved.slice(0, 3).map((template) => ({
      id: `saved-${template.id}`,
      label: template.name,
      category: template.category,
      template,
    }));
  }
  return [
    { id: "starter-fuel", label: t("Expenses.templateFuel"), category: "fuel" },
    { id: "starter-wash", label: t("Expenses.templateWash"), category: "wash" },
    { id: "starter-parking", label: t("Expenses.templateParking"), category: "parking" },
  ];
}

export function latestOtherMonth(
  availableMonths: readonly string[] | undefined,
  currentMonth: string,
): string | null {
  if (!availableMonths?.length) return null;
  const others = availableMonths.filter((m) => m !== currentMonth).sort().reverse();
  return others[0] ?? null;
}
