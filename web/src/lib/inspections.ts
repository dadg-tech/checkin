import { z } from "zod";
import type { InspectionTemplateInput } from "@shared/types";

export const inspectionPresets: InspectionTemplateInput[] = [
  {
    name: "После зимы",
    items: [
      "Сколы и ржавчина на кузове",
      "Пороги и колёсные арки",
      "Щётки стеклоочистителя",
      "Состояние шин",
      "Пыльники подвески",
    ],
  },
  {
    name: "Перед трек-днём",
    items: [
      "Давление в шинах",
      "Состояние протектора",
      "Затяжка колёсных болтов",
      "Тормозные диски и колодки",
      "Уровень тормозной жидкости",
      "Следы утечек под машиной",
    ],
  },
  {
    name: "Уровни и колодки",
    items: [
      "Уровень масла",
      "Уровень антифриза",
      "Уровень тормозной жидкости",
      "Передние колодки",
      "Задние колодки",
    ],
  },
];

export const inspectionTemplateSchema = z.object({
  name: z.string().trim().min(1, "Назовите шаблон")
    .refine((value) => Array.from(value).length <= 60, "До 60 символов"),
  items: z.string()
    .transform((text) => text.split("\n").map((line) => line.trim()).filter(Boolean))
    .refine((items) => items.length > 0, "Добавьте хотя бы один пункт")
    .refine((items) => items.length <= 50, "В шаблоне может быть до 50 пунктов")
    .refine((items) => items.every((item) => Array.from(item).length <= 120), "В каждом пункте может быть до 120 символов")
    .refine((items) => new Set(items.map((item) => item.toLowerCase())).size === items.length, "Уберите повторяющиеся пункты"),
});
