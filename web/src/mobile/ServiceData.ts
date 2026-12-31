import type { MaintenanceItem } from "@shared/types";
import { daysSinceIsoDate, formatDateRu, todayIso, yesterdayIso } from "../lib/date.ts";
import { language, locale, t } from "../lib/i18n.ts";
import { formatKopecks } from "../lib/money.ts";

const countFormat = new Intl.NumberFormat(locale);
const shortDate = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeZone: "UTC" });
export const serviceTime = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });

export function serviceDay(day: string) {
  const today = todayIso();
  return day === today ? t("ServiceData.today")
    : day === yesterdayIso() ? t("ServiceData.yesterday")
    : formatDateRu(day, Number(today.slice(0, 4)));
}

export function serviceReading(observedAt: string, now = new Date()) {
  const reading = new Date(observedAt);
  const day = todayIso(reading);
  const label = day === todayIso(now) ? t("ServiceData.today") : formatDateRu(day, 0);
  return `${label}, ${serviceTime.format(reading)}`;
}

export const serviceKm = (km: number) => `${countFormat.format(km)} ${t("ServiceData.km")}`;

function monthsLabel(months: number) {
  if (language === "en") return `${months} ${months === 1 ? "month" : "months"}`;
  const digit = months % 10;
  const teens = months % 100 >= 11 && months % 100 <= 14;
  return `${months} ${teens || digit === 0 || digit >= 5 ? "месяцев" : digit === 1 ? "месяц" : "месяца"}`;
}

export function unscheduledTask(task: MaintenanceItem) {
  return task.intervalKm === null && task.intervalMonths === null && task.dueDate === null && task.dueOdometerKm === null;
}

export function canPostponeByWeek(task: Pick<MaintenanceItem, "dueDate" | "dueOdometerKm" | "intervalKm">) {
  return task.dueDate !== null && task.dueOdometerKm === null && task.intervalKm === null;
}

export const isPlanTask = (task: MaintenanceItem) => task.kind === "service" && !(task.lastDoneDate && unscheduledTask(task));

export function hasFreshMileage(updatedAt: string | null | undefined) {
  const age = daysSinceIsoDate(updatedAt);
  return age != null && age >= 0 && age < 30;
}

export function taskLabels(task: MaintenanceItem, currency: string, freshMileage: boolean) {
  const { daysRemaining, kmRemaining, dueDate, dueOdometerKm, intervalMonths, intervalKm, expectedAmountKopecks } = task;
  const overdue = task.status === "overdue";
  const dueNow = daysRemaining === 0 || (kmRemaining !== null && kmRemaining <= 0);
  const warn = overdue || dueNow;
  const calendar = dueDate ? shortDate.format(new Date(dueDate)) : "";
  const mileage = kmRemaining === null || !freshMileage
    ? (dueOdometerKm === null ? "" : t("ServiceData.atServiceKm", { serviceKm: serviceKm(dueOdometerKm) }))
    : t("ServiceData.remainingDistance", { distance: serviceKm(Math.max(0, kmRemaining)) });
  const right = overdue ? t("ServiceData.overdue") : daysRemaining === 0 ? t("ServiceData.today")
    : [mileage, calendar].filter(Boolean).join(" · ") || t("ServiceData.oneTime");
  const rhythm = [
    intervalKm && t("ServiceData.everyServiceKm", { serviceKm: serviceKm(intervalKm) }),
    intervalMonths && t("ServiceData.everyMonthsLabel", { monthsLabel: monthsLabel(intervalMonths) }),
  ].filter(Boolean).join(" · ");
  return {
    warn,
    right,
    rhythm: rhythm || (dueDate || dueOdometerKm ? t("ServiceData.scheduled") : t("ServiceData.noDeadline")),
    estimate: expectedAmountKopecks == null ? "" : `≈ ${formatKopecks(expectedAmountKopecks, { currency })}`,
  };
}
