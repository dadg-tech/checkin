import type { MonthlySummaryResponse } from "@shared/types";
import { getCategoryMeta } from "./categories.ts";
import { locale, t } from "./i18n.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "./money.ts";
import { distanceFactor, regional } from "./regional.ts";

type AnnualTotals = Pick<MonthlySummaryResponse,
  "month" | "distanceKm" | "totalLiters" | "fuelCount" | "entryCount" |
  "serviceVisitCount" | "byCategory" | "totalKopecks">;

// Only aggregate values enter the export. Never spread a summary into it:
// cached responses can contain receipts, notes or other personal details.
export function annualReport(summary: AnnualTotals, currency: string, includeCosts = false) {
  const year = summary.month.slice(0, 4);
  if (!/^\d{4}$/.test(year)) throw new Error("Invalid reporting year");
  const amount = (minor: number) => formatKopecks(minor, { currency });
  const count = (n: number) => n.toLocaleString(locale);
  const lines = [t("annual-report.annualOwnershipReport") + " · " + year];
  function add(label: string, value: string) {
    lines.push(label + " · " + value);
  }
  if (summary.distanceKm != null && summary.distanceKm > 0) {
    add(t("annual-report.distance"), formatOdometerKm(summary.distanceKm));
  }
  add(t("annual-report.entries"), count(summary.entryCount));
  add(t("annual-report.fillUps"), count(summary.fuelCount));
  if (summary.totalLiters > 0) add(t("annual-report.recordedFuelVolume"), formatLiters(summary.totalLiters));
  add(t("annual-report.serviceVisits"), count(summary.serviceVisitCount));
  if (includeCosts) {
    lines.push("");
    add(t("annual-report.recordedExpenses"), amount(summary.totalKopecks));
    if (summary.distanceKm != null && summary.distanceKm > 0) {
      const perUnit = Math.round(summary.totalKopecks * distanceFactor / summary.distanceKm);
      add(regional.distance === "mi" ? t("annual-report.perMile") : t("annual-report.perKilometer"), amount(perUnit));
    }
    for (const item of summary.byCategory) {
      if (item.count > 0) add(getCategoryMeta(item.category).label, amount(item.totalKopecks));
    }
  }
  lines.push("", t("annual-report.basedOnRecordsInCheckInForThe"));
  return { text: lines.join("\n"), filename: "checkin-" + year + ".txt" };
}
