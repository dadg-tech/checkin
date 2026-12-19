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
  label: t("Прочее", "Other"),
  commentPlaceholder: t("Омывайка, щётки, трасса", "Washer fluid, wipers, tolls"),
  templateNamePlaceholder: t("Незамерзайка", "Winter fluid"),
};

export const CATEGORIES: readonly CategoryMeta[] = [
  {
    id: "fuel",
    label: t("Топливо", "Fuel"),
    commentPlaceholder: t("АЗС, марка топлива", "Station, fuel grade"),
    templateNamePlaceholder: t("АЗС Лукойл 95", "Regular gasoline"),
  },
  {
    id: "service",
    label: t("ТО и ремонт", "Service and repairs"),
    commentPlaceholder: t("СТО, работы, запчасти", "Workshop, labor, parts"),
    templateNamePlaceholder: t("Замена масла", "Oil change"),
  },
  {
    id: "wash",
    label: t("Мойка", "Car wash"),
    commentPlaceholder: t("Кузов, салон, коврики", "Body, interior, mats"),
    templateNamePlaceholder: t("Комплексная мойка", "Full wash"),
  },
  {
    id: "parking",
    label: t("Парковка", "Parking"),
    commentPlaceholder: t("Адрес, паркинг, тариф", "Address, garage, rate"),
    templateNamePlaceholder: t("Парковка у дома", "Home parking"),
  },
  {
    id: "insurance",
    label: t("Документы", "Documents"),
    commentPlaceholder: t("ОСАГО, налог, пошлина", "Insurance, tax, fees"),
    templateNamePlaceholder: t("Полис ОСАГО", "Insurance policy"),
  },
  {
    id: "tires",
    label: t("Шины", "Tires"),
    commentPlaceholder: t("Комплект, шиномонтаж, хранение", "Set, fitting, storage"),
    templateNamePlaceholder: t("Комплект зимних шин", "Winter tires"),
  },
  OTHER_CATEGORY,
] as const;

const CATEGORY_MAP = new Map<ExpenseCategory, CategoryMeta>(
  CATEGORIES.map((category) => [category.id, category]),
);

export function getCategoryMeta(id: ExpenseCategory): CategoryMeta {
  return CATEGORY_MAP.get(id) ?? OTHER_CATEGORY;
}
