import { language, locale, t } from "./i18n.ts";
import type { ExpenseSummaryPeriod, MonthlySummaryResponse } from "@shared/types";
import { formatDateRangeRu, formatMonthRu } from "./date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "./money.ts";

interface Metric {
  value: string;
  label: string;
}

export interface WrappedCard {
  title: string;
  period: string;
  hero: Metric;
  comparison: string | null;
  metrics: [Metric, Metric, Metric, Metric];
  text: string;
  filename: string;
}

const EQUATOR_KM = 40_075;
const plural = new Intl.PluralRules(language);

function distanceComparison(km: number): string {
  const fraction = km / EQUATOR_KM;
  if (fraction >= 0.45 && fraction < 0.5) return t("wrapped.almostHalfwayAroundTheWorld");
  if (fraction >= 0.95 && fraction < 1) return t("wrapped.almostOnceAroundTheWorld");
  if (fraction >= 1) {
    const laps = fraction.toLocaleString(locale, { maximumFractionDigits: 1 });
    return `${t("wrapped.aroundTheWorld")} × ${laps}`;
  }
  const percent = fraction.toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 });
  return fraction < 0.001 ? t("wrapped.lessThan01OfTheEquator") : `${percent} ${t("wrapped.ofTheEquator")}`;
}

function counted(count: number, one: string, few: string, many: string): string {
  const form = plural.select(count);
  return `${count} ${form === "one" ? one : form === "few" ? few : many}`;
}

export function buildWrapped(
  carName: string,
  period: Exclude<ExpenseSummaryPeriod, "all">,
  summary: MonthlySummaryResponse,
): WrappedCard | null {
  const { month, distanceKm, entryCount, fuelCount, totalLiters, serviceVisitCount, totalKopecks } = summary;
  if (serviceVisitCount == null || (!entryCount && !distanceKm && !serviceVisitCount)) return null;

  const year = month.slice(0, 4);
  const yearly = period === "year";
  const washes = summary.byCategory.find((item) => item.category === "wash")?.count ?? 0;
  const cost = { label: t("wrapped.expenses"), value: formatKopecks(totalKopecks) };
  const coverage = summary.distanceCoverage;
  const distanceLabel = coverage?.complete ? t("wrapped.distance")
    : yearly ? t("R5Journal.partialDistance") : t("MonthlyReportPanel.partialMonthDistance");
  const distance = distanceKm ? { label: distanceLabel, value: formatOdometerKm(distanceKm) } : null;
  const measuredWindow = coverage?.fromDate && coverage.toDate
    ? " · " + formatDateRangeRu(coverage.fromDate, coverage.toDate, Number(year)) : "";
  const comparison = distanceKm ? distanceComparison(distanceKm) : null;
  const fuel = totalLiters > 0
    ? { label: t("wrapped.fuel"), value: formatLiters(totalLiters) }
    : { label: t("wrapped.fillUps"), value: String(fuelCount) };
  const metrics: WrappedCard["metrics"] = [
    fuel,
    { label: t("wrapped.washes"), value: String(washes) },
    { label: t("wrapped.serviceVisits"), value: String(serviceVisitCount) },
    distance ? cost : { label: t("wrapped.entries"), value: String(entryCount) },
  ];

  const title = language === "en" || /^(?:мо[йяёе]|наш[ае]?|тво[йяёе])\s/iu.test(carName) ? carName : `Твоя ${carName}`;
  const text = [
    yearly ? `${title} ${t("wrapped.in")} ${year}${language === "ru" ? " году" : ""}` : `${title} · ${formatMonthRu(month)}`,
    "",
    ...(distance ? [`🛣 ${coverage?.complete ? t("wrapped.distanceTraveled") : distanceLabel} ${distance.value}${measuredWindow}`] : []),
    `⛽ ${totalLiters > 0 ? `${fuel.value} ${t("wrapped.ofFuel")}` : counted(fuelCount, t("wrapped.fillUp"), t("wrapped.fillUps2"), t("wrapped.fillUps3"))}`,
    `🧽 ${counted(washes, t("wrapped.wash"), t("wrapped.washes2"), t("wrapped.washes3"))}`,
    `🔧 ${counted(serviceVisitCount, t("wrapped.serviceVisit"), t("wrapped.serviceVisits2"), t("wrapped.serviceVisits3"))}`,
    `💸 ${cost.value} ${t("wrapped.spent")}`,
    ...(!distance ? [`🧾 ${counted(entryCount, t("wrapped.entry"), t("wrapped.entries2"), t("wrapped.entries3"))}`] : []),
    ...(comparison ? [`🌍 ${comparison}`] : []),
  ].join("\n");

  return {
    title,
    period: yearly ? (language === "ru" ? `${year} год` : year) : formatMonthRu(month),
    hero: distance ?? cost,
    comparison,
    metrics,
    text,
    filename: `checkin-${yearly ? year : month}.png`,
  };
}
