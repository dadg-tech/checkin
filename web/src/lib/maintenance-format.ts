import { t } from "./i18n.ts";
import type { MaintenanceItem, ServiceLogKind, Warranty } from "@shared/types";
import { daysBetweenIsoDates, formatDateRu, isValidIsoDate, shiftMonth } from "./date.ts";
import { formatOdometerKm } from "./money.ts";

export const LOG_LABELS: Record<ServiceLogKind, string> = {
  service: t("maintenance-format.service"),
  repair: t("maintenance-format.repair"),
  document: t("maintenance-format.documents"),
};

export function warrantyEnd({ endDate, endKm }: Warranty) {
  const date = formatDateRu(endDate, 0);
  return endKm === null ? date : `${date} ${t("maintenance-format.or")} ${formatOdometerKm(endKm)}`;
}

interface MaintenanceProgress {
  percent: number; // integer 0..100
  basis: "km" | "days";
}

function clampPercent(raw: number): number {
  return Math.round(Math.min(100, Math.max(0, raw)));
}

export function computeMaintenanceProgress(
  item: Pick<
    MaintenanceItem,
    | "intervalKm"
    | "kmRemaining"
    | "intervalMonths"
    | "daysRemaining"
    | "lastDoneDate"
    | "dueDate"
    | "status"
  >,
): MaintenanceProgress | null {
  const kmPercent =
    item.intervalKm != null && item.intervalKm > 0 && item.kmRemaining != null
      ? clampPercent(((item.intervalKm - item.kmRemaining) / item.intervalKm) * 100)
      : null;

  let daysPercent: number | null = null;
  if (item.daysRemaining != null) {
    let totalDays: number | null = null;
    if (item.lastDoneDate && item.dueDate) {
      const span = daysBetweenIsoDates(item.lastDoneDate, item.dueDate);
      if (span !== null && span > 0) {
        totalDays = span;
      }
    }
    if (totalDays === null && item.intervalMonths != null && item.intervalMonths > 0) {
      totalDays = Math.round(item.intervalMonths * 30.4375);
    }
    if (totalDays !== null && totalDays > 0) {
      daysPercent = clampPercent(((totalDays - item.daysRemaining) / totalDays) * 100);
    }
  }

  if (kmPercent === null && daysPercent === null) {
    if (item.status === "overdue") {
      return {
        percent: 100,
        basis: item.kmRemaining !== null && item.kmRemaining < 0 ? "km" : "days",
      };
    }
    return null;
  }

  if (kmPercent !== null && daysPercent !== null) {
    return kmPercent >= daysPercent
      ? { percent: kmPercent, basis: "km" }
      : { percent: daysPercent, basis: "days" };
  }

  return kmPercent !== null
    ? { percent: kmPercent, basis: "km" }
    : { percent: daysPercent!, basis: "days" };
}

export function formatMaintenanceRemaining({
  daysRemaining,
  kmRemaining,
}: Pick<MaintenanceItem, "daysRemaining" | "kmRemaining">): string {
  const labels: string[] = [];
  if (daysRemaining !== null) {
    labels.push(
      daysRemaining < 0
        ? `${t("maintenance-format.overdueBy")} ${-daysRemaining} ${t("maintenance-format.d")}`
        : daysRemaining === 0
          ? t("maintenance-format.today")
          : `${t("maintenance-format.in")} ${daysRemaining} ${t("maintenance-format.d")}`,
    );
  }
  if (kmRemaining !== null) {
    labels.push(
      kmRemaining < 0
        ? `${t("maintenance-format.overdueBy2")} ${formatOdometerKm(-kmRemaining)}`
        : kmRemaining === 0
          ? t("maintenance-format.mileageReached")
          : `${t("maintenance-format.dueIn")} ${formatOdometerKm(kmRemaining)}`,
    );
  }
  return labels.join(" · ") || t("maintenance-format.noDueDate");
}

export function parseMaintenanceDeepLink(
  search: string,
  startParam?: string | null,
): { tab: "maintenance"; itemId: number | null } | null {
  const params = new URLSearchParams(search);
  const idFromTelegram = /^item_([1-9]\d*)$/.exec(startParam ?? "")?.[1];
  const openTab = params.get("tab") === "maintenance";
  if (!openTab && idFromTelegram === undefined) {
    return null;
  }
  const raw = openTab ? params.get("item") : idFromTelegram;
  const id = /^[1-9]\d*$/.test(raw ?? "") ? Number(raw) : NaN;
  return { tab: "maintenance", itemId: Number.isSafeInteger(id) ? id : null };
}

export function nextMaintenanceDate(doneDate: string, months: number): string | null {
  if (!isValidIsoDate(doneDate)) {
    return null;
  }
  const month = shiftMonth(doneDate.slice(0, 7), months);
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year ?? 0, monthNumber ?? 0, 0)).getUTCDate();
  const day = Math.min(Number(doneDate.slice(8)), lastDay);
  return `${month}-${String(day).padStart(2, "0")}`;
}
