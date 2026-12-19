import type { ExpenseCategory } from "@shared/types";

interface CategoryMeta {
  id: ExpenseCategory;
  label: string;
  commentPlaceholder: string;
  templateNamePlaceholder: string;
}

const OTHER_CATEGORY: CategoryMeta = {
  id: "other",
  label: "Прочее",
  commentPlaceholder: "Омывайка, щётки, трасса",
  templateNamePlaceholder: "Незамерзайка",
};

export const CATEGORIES: readonly CategoryMeta[] = [
  {
    id: "fuel",
    label: "Топливо",
    commentPlaceholder: "АЗС, марка топлива",
    templateNamePlaceholder: "АЗС Лукойл 95",
  },
  {
    id: "service",
    label: "ТО и ремонт",
    commentPlaceholder: "СТО, работы, запчасти",
    templateNamePlaceholder: "Замена масла",
  },
  {
    id: "wash",
    label: "Мойка",
    commentPlaceholder: "Кузов, салон, коврики",
    templateNamePlaceholder: "Комплексная мойка",
  },
  {
    id: "parking",
    label: "Парковка",
    commentPlaceholder: "Адрес, паркинг, тариф",
    templateNamePlaceholder: "Парковка у дома",
  },
  {
    id: "insurance",
    label: "Документы",
    commentPlaceholder: "ОСАГО, налог, пошлина",
    templateNamePlaceholder: "Полис ОСАГО",
  },
  {
    id: "tires",
    label: "Шины",
    commentPlaceholder: "Комплект, шиномонтаж, хранение",
    templateNamePlaceholder: "Комплект зимних шин",
  },
  OTHER_CATEGORY,
] as const;

const CATEGORY_MAP = new Map<ExpenseCategory, CategoryMeta>(
  CATEGORIES.map((category) => [category.id, category]),
);

export function getCategoryMeta(id: ExpenseCategory): CategoryMeta {
  return CATEGORY_MAP.get(id) ?? OTHER_CATEGORY;
}
