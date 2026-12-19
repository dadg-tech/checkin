import { t } from "./i18n.ts";
import type { OnboardingEventRequest } from "@shared/types";
import { api } from "./api.ts";
import type { GarageDeepLinkAction } from "./garage-link.ts";

export const INTERFACE_TOUR_VERSION = "v1";

export type OnboardingRole = "owner" | "editor" | "guest";

export type AhaActionKey = "receipt" | "last_order" | "bank" | "manual";

export type ChecklistAction =
  | "setup"
  | "receipt"
  | "last_order"
  | "bank"
  | "expense"
  | "maintenance_plan"
  | "maintenance"
  | "refresh_access";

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
    title: t("Быстрое добавление расходов", "Quick expense entry"),
    description: t("Сфотографируйте чек, загрузите заказ-наряд или импортируйте банковскую выписку — поля заполнятся автоматически.", "Take a receipt photo or upload a work order or bank statement to fill in details automatically."),
    actionLabel: t("Добавить по чеку", "Add from receipt"),
    action: "receipt",
  },
  {
    id: "progressive_profile",
    title: t("План ТО и профиль авто на месте", "Service plan and car details"),
    description: t("Настраивайте календарь обслуживания, VIN и комплекты шин прямо в соответствующих разделах, без длинных анкет.", "Set up service, VIN and tires in their own sections."),
    actionLabel: t("Открыть план ТО", "Open service plan"),
    action: "maintenance_plan",
  },
  {
    id: "unified_links",
    title: t("Единые ссылки бот ↔ Mini App ↔ Web", "Bot, Mini App and web links"),
    description: t("Отправляйте чеки и выписки в Telegram-бот и мгновенно переходите к нужной машине или действию в приложении.", "Send receipts and statements to the Telegram bot, then jump to the right car or action in the app."),
    actionLabel: t("Импорт выписки", "Import statement"),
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
        title: t("Настроить профиль авто", "Set up car profile"),
        description: t("Укажите название, текущий пробег и базовые данные машины.", "Enter the car name, mileage and basic details."),
        done: !input.onboardingPending,
        actionLabel: t("Настроить", "Set up"),
        action: "setup",
      },
      {
        id: "first_expense",
        title: t("Добавить первый расход", "Add first expense"),
        description: t("Загрузите фото чека, заказ-наряд или банковскую выписку.", "Upload a receipt photo, work order or bank statement."),
        done: input.hasExpenses,
        actionLabel: t("Добавить", "Add"),
        action: "receipt",
      },
      {
        id: "maintenance_plan",
        title: t("Настроить план ТО", "Set up service plan"),
        description: t("Отметьте ближайшее обслуживание, чтобы получать напоминания вовремя.", "Schedule your next service for reminders."),
        done: input.hasMaintenance,
        actionLabel: t("Открыть ТО", "Open service"),
        action: "maintenance_plan",
      },
    ];
    const completedCount = items.filter((item) => item.done).length;
    const totalCount = items.length;
    const allDone = completedCount === totalCount;
    return {
      role: "owner",
      title: t("Быстрый старт в гараже", "Get started"),
      subtitle: t("Три коротких шага, чтобы расходы и план ТО работали на вас.", "Three steps to track expenses and service."),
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
        title: t("Добавить первый расход", "Add first expense"),
        description: t("Запишите заправку, мойку или визит на сервис по этой машине.", "Log fuel, a wash or a workshop visit for this car."),
        done: input.hasExpenses,
        actionLabel: t("Добавить", "Add"),
        action: "expense",
      },
      {
        id: "review_maintenance",
        title: t("Проверить план ТО", "Review service plan"),
        description: t("Посмотрите ближайшие регламентные работы и напоминания.", "See upcoming maintenance tasks and reminders."),
        done: input.hasMaintenance,
        actionLabel: t("Открыть ТО", "Open service"),
        action: "maintenance",
      },
    ];
    const completedCount = items.filter((item) => item.done).length;
    const totalCount = items.length;
    const allDone = completedCount === totalCount;
    return {
      role: "editor",
      title: t("Семейный доступ к авто", "Family car access"),
      subtitle: t("Вы можете добавлять расходы, пробег и работы, а редактировать только свои записи.", "Add expenses, mileage and service. You can edit only your records."),
      items,
      completedCount,
      totalCount,
      allDone,
      visible: !input.dismissed && !allDone,
    };
  }

  return {
    role: "guest",
    title: t("Режим просмотра", "Read-only access"),
    subtitle: t("Вы можете смотреть расходы, историю и план ТО этой машины. Добавление и редактирование записей недоступны.", "View expenses, history and service plans for this car. You cannot add or edit records."),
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

function tourBannerDismissedKey(userId: number, version: string): string {
  return `checkin:onboarding:tour:${userId}:${version}`;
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
