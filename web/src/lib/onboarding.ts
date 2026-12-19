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
    title: "Быстрое добавление расходов",
    description: "Сфотографируйте чек, загрузите заказ-наряд или импортируйте банковскую выписку — поля заполнятся автоматически.",
    actionLabel: "Добавить по чеку",
    action: "receipt",
  },
  {
    id: "progressive_profile",
    title: "План ТО и профиль авто на месте",
    description: "Настраивайте календарь обслуживания, VIN и комплекты шин прямо в соответствующих разделах, без длинных анкет.",
    actionLabel: "Открыть план ТО",
    action: "maintenance_plan",
  },
  {
    id: "unified_links",
    title: "Единые ссылки бот ↔ Mini App ↔ Web",
    description: "Отправляйте чеки и выписки в Telegram-бот и мгновенно переходите к нужной машине или действию в приложении.",
    actionLabel: "Импорт выписки",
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
        title: "Настроить профиль авто",
        description: "Укажите название, текущий пробег и базовые данные машины.",
        done: !input.onboardingPending,
        actionLabel: "Настроить",
        action: "setup",
      },
      {
        id: "first_expense",
        title: "Добавить первый расход",
        description: "Загрузите фото чека, заказ-наряд или банковскую выписку.",
        done: input.hasExpenses,
        actionLabel: "Добавить",
        action: "receipt",
      },
      {
        id: "maintenance_plan",
        title: "Настроить план ТО",
        description: "Отметьте ближайшее обслуживание, чтобы получать напоминания вовремя.",
        done: input.hasMaintenance,
        actionLabel: "Открыть ТО",
        action: "maintenance_plan",
      },
    ];
    const completedCount = items.filter((item) => item.done).length;
    const totalCount = items.length;
    const allDone = completedCount === totalCount;
    return {
      role: "owner",
      title: "Быстрый старт в гараже",
      subtitle: "Три коротких шага, чтобы расходы и план ТО работали на вас.",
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
        title: "Добавить первый расход",
        description: "Запишите заправку, мойку или визит на сервис по этой машине.",
        done: input.hasExpenses,
        actionLabel: "Добавить",
        action: "expense",
      },
      {
        id: "review_maintenance",
        title: "Проверить план ТО",
        description: "Посмотрите ближайшие регламентные работы и напоминания.",
        done: input.hasMaintenance,
        actionLabel: "Открыть ТО",
        action: "maintenance",
      },
    ];
    const completedCount = items.filter((item) => item.done).length;
    const totalCount = items.length;
    const allDone = completedCount === totalCount;
    return {
      role: "editor",
      title: "Семейный доступ к авто",
      subtitle: "Вы можете добавлять расходы, пробег и работы, а редактировать только свои записи.",
      items,
      completedCount,
      totalCount,
      allDone,
      visible: !input.dismissed && !allDone,
    };
  }

  return {
    role: "guest",
    title: "Режим просмотра",
    subtitle: "Вы можете смотреть расходы, историю и план ТО этой машины. Добавление и редактирование записей недоступны.",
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
