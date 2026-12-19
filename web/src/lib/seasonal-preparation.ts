import { t } from "./i18n.ts";
import type { CarResponse, InspectionTemplateInput, TireSeason, TiresResponse } from "@shared/types";
import { formatOdometerKm } from "./money.ts";
import { tireSetUsage } from "./tires.ts";

export const seasons = ["Весна", "Лето", "Осень", "Зима"] as const;
export type Season = typeof seasons[number];

export function currentSeason(now = new Date()): Season {
  return seasons[Math.floor((now.getMonth() - 2) / 3)] ?? "Зима";
}

export const seasonalPresets: Record<Season, InspectionTemplateInput> = {
  Весна: {
    name: t("seasonal-preparation.springPreparation"),
    items: [
      t("seasonal-preparation.summerTiresAndTreadCondition"),
      t("seasonal-preparation.roadSaltAndCorrosionOnSillsAndWheel"),
      t("seasonal-preparation.winterSuspensionDamage"),
      t("seasonal-preparation.wiperBladesAndWasherNozzles"),
      t("seasonal-preparation.cabinFilterAndVentilation"),
    ],
  },
  Лето: {
    name: t("seasonal-preparation.summerPreparation"),
    items: [
      t("seasonal-preparation.summerTirePressureAndTreadWear"),
      t("seasonal-preparation.coolantLevelWhenTheEngineIsCold"),
      t("seasonal-preparation.radiatorCleanliness"),
      t("seasonal-preparation.airConditioning"),
      t("seasonal-preparation.brakeConditionBeforeLongTrips"),
    ],
  },
  Осень: {
    name: t("seasonal-preparation.autumnPreparation"),
    items: [
      t("seasonal-preparation.winterTireReadiness"),
      t("seasonal-preparation.wiperBlades"),
      t("seasonal-preparation.lowBeamsAndTailLights"),
      t("seasonal-preparation.defoggingAndWindowHeating"),
      t("seasonal-preparation.drainsBelowTheWindshield"),
    ],
  },
  Зима: {
    name: t("seasonal-preparation.winterPreparation"),
    items: [
      t("seasonal-preparation.winterTiresPressureAndTread"),
      t("seasonal-preparation.batteryChargeAndCondition"),
      t("seasonal-preparation.coolantFreezeProtection"),
      t("seasonal-preparation.winterWasherFluid"),
      t("seasonal-preparation.heaterAndRearWindowDefroster"),
      t("seasonal-preparation.brushAndIceScraperInTheTrunk"),
    ],
  },
};

export function tirePreparation(
  season: Season,
  tires: TiresResponse,
  car: Pick<CarResponse, "odometerKm" | "odometerUpdatedAt">,
): string {
  const target: TireSeason = season === "Весна" || season === "Лето" ? "summer" : "winter";
  const label = target === "summer" ? t("seasonal-preparation.summerTires") : t("seasonal-preparation.winterTires");
  const set = tires.sets.find((s) => s.season === target);
  if (!set) return t("seasonal-preparation.checkYourTireSetUnderSeasonalTiresIn");
  const { active, mileageKm } = tireSetUsage(set, tires.changeovers, car);
  const title = set.model ? label + " · " + set.model : label;
  const notes = [active ? t("seasonal-preparation.currentlyFittedAccordingToTheLog") : t("seasonal-preparation.checkBeforeSwitchingAsTheWeatherChanges")];
  if (!active && set.storageLocation) notes.push(t("seasonal-preparation.storedAt") + set.storageLocation);
  if (mileageKm !== null) {
    notes.push(t("seasonal-preparation.mileage") + formatOdometerKm(mileageKm));
    if (set.lifespanKm && mileageKm >= set.lifespanKm) notes.push(t("seasonal-preparation.expectedLifespanReached"));
  }
  return title + " — " + notes.join(", ") + ".";
}
