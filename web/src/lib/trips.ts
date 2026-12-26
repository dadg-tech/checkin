import type { Trip } from "@shared/types";
import { daysBetweenIsoDates } from "./date.ts";
import { locale, t } from "./i18n.ts";
import { z } from "zod";
import { formatOdometerKm, parseOdometerKm, parseRublesToKopecks } from "./money.ts";

const dateFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// Device and server calendar dates can differ by two days across the date line.
// Only the trip's expense list can confirm membership within this window.
export function tripMayIncludeDate(trip: Pick<Trip, "startDate" | "endDate">, date: string) {
  return (daysBetweenIsoDates(trip.startDate, date) ?? 0) >= -2 &&
    (!trip.endDate || (daysBetweenIsoDates(trip.endDate, date) ?? 0) <= 2);
}

export function tripDates(trip: Trip) {
  return !trip.endDate || trip.startDate === trip.endDate
    ? dateFormat.format(new Date(trip.startDate))
    : dateFormat.formatRange(new Date(trip.startDate), new Date(trip.endDate));
}

export function tripFormSchema(currentKm: number) {
  return z.object({
    name: z.string().trim().min(1, t("trips.nameYourTrip"))
      .refine((value) => Array.from(value).length <= 80, t("trips.upTo80Characters")),
    odometerKm: z.string().transform((input, ctx) => {
      const km = parseOdometerKm(input);
      if (km !== null && km >= currentKm) return km;
      ctx.addIssue({
        code: "custom",
        message: km === null ? t("trips.enterAWholeNumberFrom1To9") : t("trips.enterAtLeastFormatOdometerKm", { formatOdometerKm: formatOdometerKm(currentKm) }),
      });
      return z.NEVER;
    }),
    budget: z.string().trim().transform((input, ctx) => {
      if (!input) return undefined;
      const amount = parseRublesToKopecks(input);
      if (amount !== null) return amount;
      ctx.addIssue({ code: "custom", message: t("trips.enter001To100000000With") });
      return z.NEVER;
    }),
  }).transform(({ name, odometerKm, budget }) => ({ name, odometerKm, budgetKopecks: budget }));
}
