import { isValidIsoDate } from "./date.ts";

export type DateSegment = "day" | "month" | "year";

export interface DateSegments {
  day: string;
  month: string;
  year: string;
}

export interface CalendarCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

export const EMPTY_DATE_SEGMENTS: DateSegments = { day: "", month: "", year: "" };

export const SEGMENT_LENGTHS: Record<DateSegment, number> = { day: 2, month: 2, year: 4 };

const MS_PER_DAY = 86_400_000;
const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;

function utcMs(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

function isoFromUtcMs(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function monthIso(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function parseIsoSegments(iso: string): DateSegments | null {
  if (!isValidIsoDate(iso)) return null;
  const [year, month, day] = iso.split("-");
  return { day: day!, month: month!, year: year! };
}

export function normalizeSegmentInput(segment: DateSegment, raw: string): string {
  return raw.replace(/\D/g, "").slice(0, SEGMENT_LENGTHS[segment]);
}

export function padSegment(segment: DateSegment, value: string): string {
  if (!value || segment === "year") return value;
  return value.padStart(2, "0");
}

export function composeIsoFromSegments(segments: DateSegments): string {
  if (segments.year.length !== 4 || !segments.day || !segments.month) return "";
  const iso = `${segments.year}-${padSegment("month", segments.month)}-${padSegment("day", segments.day)}`;
  return isValidIsoDate(iso) ? iso : "";
}

export function stepSegmentValue(
  segment: DateSegment,
  value: string,
  delta: number,
  fallbackYear: number,
): string {
  const parsed = /^\d+$/.test(value) ? Number(value) : null;
  if (segment === "year") {
    if (parsed === null || parsed < 1 || parsed > 9999) {
      return String(Math.min(9999, Math.max(1, fallbackYear)));
    }
    return String(Math.min(9999, Math.max(1, parsed + delta)));
  }
  const max = segment === "day" ? 31 : 12;
  if (parsed === null || parsed < 1 || parsed > max) {
    return String(parsed !== null && parsed > max ? max : 1).padStart(2, "0");
  }
  const next = (((parsed - 1 + delta) % max) + max) % max + 1;
  return String(next).padStart(2, "0");
}

export function daysInMonth(month: string): number {
  const match = MONTH_PATTERN.exec(month);
  if (!match) return 0;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]);
  if (monthIndex < 1 || monthIndex > 12) return 0;
  return new Date(utcMs(year, monthIndex + 1, 1) - MS_PER_DAY).getUTCDate();
}

export function weekdayIndex(iso: string): number {
  if (!isValidIsoDate(iso)) return 0;
  const [year, month, day] = iso.split("-").map(Number);
  return (new Date(utcMs(year!, month!, day!)).getUTCDay() + 6) % 7;
}

export function shiftIsoDate(iso: string, deltaDays: number): string {
  if (!isValidIsoDate(iso)) return iso;
  const [year, month, day] = iso.split("-").map(Number);
  return isoFromUtcMs(utcMs(year!, month!, day!) + deltaDays * MS_PER_DAY);
}

export function shiftIsoMonths(iso: string, deltaMonths: number): string {
  const parts = parseIsoSegments(iso);
  if (!parts) return iso;
  const totalMonths = Number(parts.year) * 12 + (Number(parts.month) - 1) + deltaMonths;
  const year = Math.floor(totalMonths / 12);
  const month = (((totalMonths % 12) + 12) % 12) + 1;
  const targetMonth = monthIso(year, month);
  const day = Math.min(Number(parts.day), daysInMonth(targetMonth));
  return `${targetMonth}-${String(day).padStart(2, "0")}`;
}

export function clampIsoDate(iso: string, max: string): string {
  return iso > max ? max : iso;
}

export function monthGrid(month: string): CalendarCell[] {
  const match = MONTH_PATTERN.exec(month);
  if (!match) return [];
  const year = Number(match[1]);
  const monthIndex = Number(match[2]);
  if (monthIndex < 1 || monthIndex > 12) return [];
  const firstMs = utcMs(year, monthIndex, 1);
  const first = new Date(firstMs);
  const offset = (first.getUTCDay() + 6) % 7;
  const startMs = firstMs - offset * MS_PER_DAY;
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(startMs + index * MS_PER_DAY);
    const cellMonth = date.getUTCMonth() + 1;
    return {
      iso: isoFromUtcMs(date.getTime()),
      day: date.getUTCDate(),
      inMonth: cellMonth === monthIndex,
    };
  });
}
