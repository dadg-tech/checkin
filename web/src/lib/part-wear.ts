import { t } from "./i18n.ts";
import type { InstalledPart } from "@shared/types";
import { daysBetweenIsoDates, shiftMonth } from "./date.ts";
import type { PartHistory } from "./parts.ts";

interface PartWearGuide {
  id: string;
  label: string;
  match: RegExp;
  exclude?: RegExp;
  typicalKm?: number;
  typicalMonths?: number;
}

export const PART_WEAR_GUIDES: readonly PartWearGuide[] = [
  { id: "front-pads", label: t("part-wear.frontBrakePads"), match: /\b(?:brake )?pads?\b|колод/, exclude: /ручник|стояночн|датчик/, typicalKm: 35_000 },
  { id: "rear-pads", label: t("part-wear.rearBrakePads"), match: /\b(?:brake )?pads?\b|колод/, exclude: /ручник|стояночн|датчик/, typicalKm: 45_000 },
  { id: "brake-discs", label: t("part-wear.brakeDiscs"), match: /\bbrake (?:dis[ck]s?|rotors?)\b|тормозн.*диск|диск.*тормозн/, typicalKm: 75_000 },
  { id: "spark-plugs", label: t("part-wear.sparkPlugs"), match: /\bspark plugs?\b|свеч/, exclude: /накал/, typicalKm: 45_000 },
  { id: "air-filter", label: t("part-wear.engineAirFilter"), match: /\b(?:engine )?air filters?\b|воздушн.*фильтр|фильтр.*воздушн/, exclude: /салон/, typicalKm: 15_000, typicalMonths: 12 },
  { id: "cabin-filter", label: t("part-wear.cabinAirFilter"), match: /\b(?:cabin|pollen)(?: air)? filters?\b|салон.*фильтр|фильтр.*салон/, typicalKm: 15_000, typicalMonths: 12 },
  { id: "oil-filter", label: t("part-wear.oilFilter"), match: /\boil filters?\b|маслян.*фильтр|фильтр.*маслян|фильтр.*масл/, exclude: /акпп|коробк|трансмис/, typicalKm: 10_000, typicalMonths: 12 },
  { id: "fuel-filter", label: t("part-wear.fuelFilter"), match: /\bfuel filters?\b|топлив.*фильтр|фильтр.*топлив/, typicalKm: 40_000 },
  { id: "battery", label: t("part-wear.battery"), match: /\bbatter(?:y|ies)\b|аккумулятор|(?:^| )акб(?: |$)/, exclude: /клемм|кронштейн/, typicalMonths: 48 },
  { id: "shock-absorbers", label: t("part-wear.shockAbsorbers"), match: /\bshock absorbers?\b|амортизатор/, exclude: /капот|багажник|упор|пыльник|опор|отбойник/, typicalKm: 80_000 },
  { id: "timing-belt", label: t("part-wear.timingBelt"), match: /\btiming belt\b|реме?н.*грм|грм.*реме?н/, exclude: /кожух|крышк|сальник|шестерн/, typicalKm: 90_000, typicalMonths: 60 },
  { id: "drive-belt", label: t("part-wear.driveBelt"), match: /\b(?:drive|serpentine|accessory) belt\b|приводн.*ремен|ремен.*привод|ремен.*генератор|поликлинов.*ремен/, exclude: /грм|ролик|натяжител[ья]|кожух|крышк/, typicalKm: 60_000 },
  { id: "wipers", label: t("part-wear.wiperBlades"), match: /\bwiper blades?\b|щетк.*стеклоочистител|стеклоочистител.*щетк|дворник/, typicalMonths: 12 },
  { id: "brake-fluid", label: t("part-wear.brakeFluid"), match: /\bbrake fluid\b|тормозн.*жидкост|жидкост.*тормозн/, exclude: /бач[ок]|крышк|датчик|шланг|трубк/, typicalMonths: 24 },
  { id: "coolant", label: t("part-wear.coolant"), match: /\b(?:antifreeze|coolant)\b|антифриз|охлаждающ.*жидкост|жидкост.*охлаждающ/, exclude: /бач[ок]|крышк|датчик|патруб|шланг|радиатор|помп|термостат/, typicalKm: 60_000, typicalMonths: 48 },
];

export type PartWearStatus = "ok" | "approaching" | "overdue" | "unknown";

export interface PartWearEstimate {
  elapsedKm: number | null;
  ageDays: number | null;
  ageLabel: string;
  guideLabel?: string;
  expectedKm?: number;
  expectedMonths?: number;
  wearPercent: number | null;
  status: PartWearStatus;
  summary: string;
}

type PartInstallation = Pick<InstalledPart, "name" | "axle" | "doneDate">;

function findGuide(part: PartInstallation): PartWearGuide | undefined {
  const name = part.name.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\d]+/gu, " ").trim();
  const axle = part.axle ?? (/передн|спереди|\bfront\b/.test(name) ? "front" : /задн|сзади|\brear\b/.test(name) ? "rear" : undefined);
  if (/\b(?:sensor|hose|bracket|tank|reservoir|cap|cover|housing|terminal|pulley|tensioner|clip|seal|gasket|pump|radiator|wiring|tool|tester)\b/.test(name)) return;
  return PART_WEAR_GUIDES.find(guide =>
    (guide.id !== "air-filter" || !/\b(?:cabin|pollen)\b/.test(name)) &&
    guide.match.test(name) && !guide.exclude?.test(name) &&
    (guide.id !== "front-pads" || axle === "front") &&
    (guide.id !== "rear-pads" || axle === "rear"));
}

function monthAnniversary(from: string, months: number): string {
  const month = shiftMonth(from.slice(0, 7), months);
  const followingMonth = shiftMonth(month, 1);
  const daysInMonth = daysBetweenIsoDates(month + "-01", followingMonth + "-01")!;
  return month + "-" + String(Math.min(Number(from.slice(-2)), daysInMonth)).padStart(2, "0");
}

function calendarAgeMonths(from: string, today: string): number {
  let months = (Number(today.slice(0, 4)) - Number(from.slice(0, 4))) * 12
    + Number(today.slice(5, 7)) - Number(from.slice(5, 7));
  if (monthAnniversary(from, months) > today) months--;
  const anniversary = monthAnniversary(from, months);
  const days = daysBetweenIsoDates(anniversary, today)!;
  const intervalDays = daysBetweenIsoDates(anniversary, monthAnniversary(from, months + 1))!;
  return months + days / intervalDays;
}

function formatAge(ageDays: number | null, ageMonths: number | null): string {
  if (ageDays === null || ageMonths === null) return "";
  const months = Math.floor(ageMonths);
  if (months < 1) return ageDays === 0 ? t("part-wear.today") : t("part-wear.agedaysD", { ageDays: ageDays });
  if (months < 12) return t("part-wear.monthsMo", { months: months });
  const years = t("part-wear.valueYr", { value: Math.floor(months / 12) });
  return months % 12 === 0 ? years : t("part-wear.yearsValueMo", { years: years, value: months % 12 });
}

export function estimatePartWear(part: PartInstallation, elapsedKm: number | null, today: string): PartWearEstimate {
  const days = daysBetweenIsoDates(part.doneDate, today);
  const ageDays = days !== null && days >= 0 ? days : null;
  const ageMonths = ageDays === null ? null : calendarAgeMonths(part.doneDate, today);
  const guide = findGuide(part);
  const mileageRatio = guide?.typicalKm && elapsedKm !== null ? elapsedKm / guide.typicalKm : null;
  const ageRatio = guide?.typicalMonths && ageMonths !== null ? ageMonths / guide.typicalMonths : null;
  const wearPercent = mileageRatio === null && ageRatio === null
    ? null : Math.floor(100 * Math.max(mileageRatio ?? 0, ageRatio ?? 0));
  const status: PartWearStatus = wearPercent === null ? "unknown"
    : wearPercent >= 100 ? "overdue" : wearPercent >= 80 ? "approaching" : "ok";
  const summary = status === "unknown" ? t("part-wear.insufficientDataToEstimateWear")
    : status === "overdue" ? t("part-wear.typicalServiceLifeExceeded")
    : t(`Использовано ~${wearPercent}% ресурса${status === "approaching" ? " · скоро проверка" : ""}`, `~${wearPercent}% of expected life used${status === "approaching" ? " · check soon" : ""}`);
  return {
    elapsedKm, ageDays, ageLabel: formatAge(ageDays, ageMonths), wearPercent, status, summary,
    ...(guide && { guideLabel: guide.label, expectedKm: guide.typicalKm, expectedMonths: guide.typicalMonths }),
  };
}

export function needsPartWearAttention(status: PartWearStatus): boolean {
  return status === "approaching" || status === "overdue";
}

export function summarizePartWear(histories: readonly PartHistory[], today: string) {
  let overdueCount = 0;
  let approachingCount = 0;
  for (const { current, distanceKm } of histories) {
    const { status } = estimatePartWear(current, distanceKm, today);
    if (status === "overdue") overdueCount++;
    if (status === "approaching") approachingCount++;
  }
  return { total: histories.length, attentionCount: overdueCount + approachingCount, overdueCount, approachingCount };
}
