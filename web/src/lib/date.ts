import { regional } from "./regional.ts";
import { locale, t } from "./i18n.ts";
const MONTHS_NOMINATIVE = [
  t("date.january"),
  t("date.february"),
  t("date.march"),
  t("date.april"),
  t("date.may"),
  t("date.june"),
  t("date.july"),
  t("date.august"),
  t("date.september"),
  t("date.october"),
  t("date.november"),
  t("date.december"),
] as const;

const MONTHS_SHORT_GENITIVE = [
  t("date.jan"),
  t("date.feb"),
  t("date.mar"),
  t("date.apr"),
  t("date.may2"),
  t("date.jun"),
  t("date.jul"),
  t("date.aug"),
  t("date.sep"),
  t("date.oct"),
  t("date.nov"),
  t("date.dec"),
] as const;

const MS_PER_DAY = 86_400_000;

export function todayIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function yesterdayIso(now: Date = new Date()): string {
  return todayIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
}

export function currentMonthIso(now: Date = new Date()): string {
  return todayIso(now).slice(0, 7);
}

function isoToUtcMs(value: string): number | null {
  if (!isValidIsoDate(value)) {
    return null;
  }
  const [y, m, d] = value.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

export function daysBetweenIsoDates(fromIso: string, toIso: string): number | null {
  const fromMs = isoToUtcMs(fromIso);
  const toMs = isoToUtcMs(toIso);
  if (fromMs === null || toMs === null) {
    return null;
  }
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

export function addDays(iso: string, days: number): string {
  const date = new Date(iso + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function daysSinceIsoDate(
  iso: string | null | undefined,
  today: string = todayIso(),
): number | null {
  if (!iso) {
    return null;
  }
  return daysBetweenIsoDates(iso, today);
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return false;
  }
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

export function shiftMonth(monthIso: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthIso);
  if (!match) {
    return currentMonthIso();
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1 + delta;
  const shiftedYear = year + Math.floor(monthIndex / 12);
  const normalizedMonth = ((monthIndex % 12) + 12) % 12;
  return `${shiftedYear}-${String(normalizedMonth + 1).padStart(2, "0")}`;
}

export function formatMonthRu(monthIso: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthIso);
  if (!match) {
    return monthIso;
  }
  const year = match[1];
  const monthIndex = Number(match[2]) - 1;
  const name = MONTHS_NOMINATIVE[monthIndex];
  if (!name) {
    return monthIso;
  }
  if (regional.region !== "auto") return new Date(monthIso + "-01").toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  return `${name} ${year}`;
}

export function formatFullDateRu(iso: string, referenceYear?: number): string {
  return new Date(iso).toLocaleDateString(locale, {
    day: "numeric", month: "long", timeZone: "UTC",
    year: Number(iso.slice(0, 4)) !== referenceYear ? "numeric" : undefined,
  });
}

export function formatDateRangeRu(start: string, end: string, referenceYear: number): string {
  const last = formatFullDateRu(end, referenceYear);
  if (start === end) return last;
  if (start.slice(0, 7) === end.slice(0, 7) && locale !== "en-US" && locale !== "en-CA") return Number(start.slice(-2)) + "–" + last;
  return formatFullDateRu(start, referenceYear) + " – " + last;
}

export function formatDateRu(iso: string, referenceYear?: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    return iso;
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthName = MONTHS_SHORT_GENITIVE[monthIndex];
  if (!monthName) {
    return iso;
  }
  if (regional.region !== "auto" && isValidIsoDate(iso)) return new Date(iso).toLocaleDateString(locale, {
    day: "numeric", month: "short", timeZone: "UTC",
    year: referenceYear !== undefined && year !== referenceYear ? "numeric" : undefined,
  });
  if (referenceYear !== undefined && year !== referenceYear) {
    return `${day} ${monthName} ${year}`;
  }
  return `${day} ${monthName}`;
}

export function formatExpenseDateRu(
  iso: string,
  precision?: "day" | "month",
  referenceYear?: number,
): string {
  if (precision === "month") {
    return formatMonthRu(iso.slice(0, 7));
  }
  return formatDateRu(iso, referenceYear);
}
