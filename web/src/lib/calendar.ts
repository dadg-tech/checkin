import { getDayOfWeek, parseDate, startOfWeek } from "@internationalized/date";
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
  if (!isValidIsoDate(month + "-01")) return 0;
  const start = parseDate(month + "-01");
  return start.calendar.getDaysInMonth(start);
}

export function weekdayIndex(iso: string): number {
  return isValidIsoDate(iso) ? getDayOfWeek(parseDate(iso), "en-GB", "mon") : 0;
}

export function shiftIsoDate(iso: string, days: number): string {
  return isValidIsoDate(iso) ? parseDate(iso).add({ days }).toString() : iso;
}

export function shiftIsoMonths(iso: string, months: number): string {
  return isValidIsoDate(iso) ? parseDate(iso).add({ months }).toString() : iso;
}

export function clampIsoDate(iso: string, max: string): string {
  return iso > max ? max : iso;
}

export function monthGrid(month: string): CalendarCell[] {
  if (!isValidIsoDate(month + "-01")) return [];
  const first = parseDate(month + "-01");
  const start = startOfWeek(first, "en-GB", "mon");
  return Array.from({ length: 42 }, (_, days) => {
    const date = start.add({ days });
    return { iso: date.toString(), day: date.day, inMonth: date.month === first.month };
  });
}
