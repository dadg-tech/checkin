import { t } from "./i18n.ts";
import type { ExpenseCategory } from "@shared/types";

interface CategoryMeta {
  id: ExpenseCategory;
  label: string;
  commentPlaceholder: string;
  templateNamePlaceholder: string;
}

const OTHER_CATEGORY: CategoryMeta = {
  id: "other",
  label: t("categories.other"),
  commentPlaceholder: t("categories.washerFluidWipersTolls"),
  templateNamePlaceholder: t("categories.winterFluid"),
};

export const CATEGORIES: readonly CategoryMeta[] = [
  {
    id: "fuel",
    label: t("categories.fuel"),
    commentPlaceholder: t("categories.stationFuelGrade"),
    templateNamePlaceholder: t("categories.regularGasoline"),
  },
  {
    id: "service",
    label: t("categories.serviceAndRepairs"),
    commentPlaceholder: t("categories.workshopLaborParts"),
    templateNamePlaceholder: t("categories.oilChange"),
  },
  {
    id: "wash",
    label: t("categories.carWash"),
    commentPlaceholder: t("categories.bodyInteriorMats"),
    templateNamePlaceholder: t("categories.fullWash"),
  },
  {
    id: "parking",
    label: t("categories.parking"),
    commentPlaceholder: t("categories.addressGarageRate"),
    templateNamePlaceholder: t("categories.homeParking"),
  },
  {
    id: "insurance",
    label: t("categories.documents"),
    commentPlaceholder: t("categories.insuranceTaxFees"),
    templateNamePlaceholder: t("categories.insurancePolicy"),
  },
  {
    id: "tires",
    label: t("categories.tires"),
    commentPlaceholder: t("categories.setFittingStorage"),
    templateNamePlaceholder: t("categories.winterTires"),
  },
  OTHER_CATEGORY,
] as const;

const CATEGORY_MAP = new Map<ExpenseCategory, CategoryMeta>(
  CATEGORIES.map((category) => [category.id, category]),
);

export function getCategoryMeta(id: ExpenseCategory): CategoryMeta {
  return CATEGORY_MAP.get(id) ?? OTHER_CATEGORY;
}
