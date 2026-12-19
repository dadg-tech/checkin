import { language, t } from "./i18n.ts";
import type { CalendarFeedFilters, CalendarFeedResponse } from "@shared/types";

export const CALENDAR_FEED_CATEGORIES = [
  { key: "includeMaintenance", label: t("calendar-feed.maintenanceAndReminders") },
  { key: "includeInsurance", label: t("calendar-feed.insuranceAndDocuments") },
  { key: "includeWarranties", label: t("calendar-feed.warranties") },
  { key: "includeTires", label: t("calendar-feed.seasonalTireChanges") },
  { key: "includeTax", label: t("calendar-feed.vehicleTax1December") },
] as const satisfies readonly { key: keyof CalendarFeedFilters; label: string }[];

export const DEFAULT_CALENDAR_FEED_FILTERS: CalendarFeedFilters = {
  includeMaintenance: true,
  includeInsurance: true,
  includeWarranties: true,
  includeTires: true,
  includeTax: true,
};

export function buildCalendarFeedUrls(origin: string, path: string, lang = language): { httpsUrl: string; webcalUrl: string } {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const httpsUrl = `${cleanOrigin}${cleanPath}${lang === "en" ? "?lang=en" : ""}`;
  const webcalUrl = httpsUrl.replace(/^https?:\/\//i, "webcal://");
  return { httpsUrl, webcalUrl };
}

export function toggleCalendarFeedFilter(
  filters: CalendarFeedFilters,
  key: keyof CalendarFeedFilters,
): CalendarFeedFilters {
  return { ...filters, [key]: !filters[key] };
}

export interface CalendarFeedDraftState {
  active: boolean;
  filters: CalendarFeedFilters;
  issuedPath: string;
}

export function toggleCalendarFeedDraft(
  state: CalendarFeedDraftState,
  key: keyof CalendarFeedFilters,
): { state: CalendarFeedDraftState; persist: boolean } {
  return {
    state: { ...state, filters: toggleCalendarFeedFilter(state.filters, key) },
    persist: state.active,
  };
}

export function applyCalendarFeedCreated(
  state: CalendarFeedDraftState,
  response: CalendarFeedResponse,
): CalendarFeedDraftState {
  return {
    active: response.active,
    filters: { ...DEFAULT_CALENDAR_FEED_FILTERS, ...response.filters },
    issuedPath: response.path || state.issuedPath,
  };
}

export function applyCalendarFeedRevoked(state: CalendarFeedDraftState): CalendarFeedDraftState {
  return { active: false, filters: state.filters, issuedPath: "" };
}
