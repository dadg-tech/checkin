import { t } from "./i18n.ts";
import { z } from "zod";
import type { InspectionTemplateInput } from "@shared/types";

export const inspectionPresets: InspectionTemplateInput[] = [
  {
    name: t("inspections.afterWinter"),
    items: [
      t("inspections.bodyChipsAndRust"),
      t("inspections.sillsAndWheelArches"),
      t("inspections.wiperBlades"),
      t("inspections.tireCondition"),
      t("inspections.suspensionDustBoots"),
    ],
  },
  {
    name: t("inspections.beforeATrackDay"),
    items: [
      t("inspections.tirePressure"),
      t("inspections.treadCondition"),
      t("inspections.wheelBoltTorque"),
      t("inspections.brakeDiscsAndPads"),
      t("inspections.brakeFluidLevel"),
      t("inspections.leaksUnderTheCar"),
    ],
  },
  {
    name: t("inspections.fluidLevelsAndPads"),
    items: [
      t("inspections.oilLevel"),
      t("inspections.coolantLevel"),
      t("inspections.brakeFluidLevel"),
      t("inspections.frontBrakePads"),
      t("inspections.rearBrakePads"),
    ],
  },
];

export const inspectionTemplateSchema = z.object({
  name: z.string().trim().min(1, t("inspections.nameTheTemplate"))
    .refine((value) => Array.from(value).length <= 60, t("inspections.upTo60Characters")),
  items: z.string()
    .transform((text) => text.split("\n").map((line) => line.trim()).filter(Boolean))
    .refine((items) => items.length > 0, t("inspections.addAtLeastOneItem"))
    .refine((items) => items.length <= 50, t("inspections.useUpTo50ItemsPerTemplate"))
    .refine((items) => items.every((item) => Array.from(item).length <= 120), t("inspections.useUpTo120CharactersPerItem"))
    .refine((items) => new Set(items.map((item) => item.toLowerCase())).size === items.length, t("inspections.removeDuplicateItems")),
});
