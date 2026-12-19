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
    name: "Подготовка к весне",
    items: [
      "Летние шины и состояние протектора",
      "Следы реагентов и коррозии на порогах и арках",
      "Повреждения подвески после зимы",
      "Состояние щёток и форсунок омывателя",
      "Салонный фильтр и вентиляция",
    ],
  },
  Лето: {
    name: "Подготовка к лету",
    items: [
      "Давление в летних шинах и износ протектора",
      "Уровень охлаждающей жидкости на холодном двигателе",
      "Чистота радиаторов",
      "Работа кондиционера",
      "Состояние тормозов перед дальними поездками",
    ],
  },
  Осень: {
    name: "Подготовка к осени",
    items: [
      "Готовность зимнего комплекта шин",
      "Состояние щёток стеклоочистителя",
      "Ближний свет и задние фонари",
      "Обдув и обогрев стёкол",
      "Чистота водостоков под лобовым стеклом",
    ],
  },
  Зима: {
    name: "Подготовка к зиме",
    items: [
      "Зимние шины, давление и протектор",
      "Заряд и состояние аккумулятора",
      "Морозостойкость охлаждающей жидкости",
      "Зимняя жидкость в бачке омывателя",
      "Работа отопителя и обогрева заднего стекла",
      "Щётка и скребок в багажнике",
    ],
  },
};

export function tirePreparation(
  season: Season,
  tires: TiresResponse,
  car: Pick<CarResponse, "odometerKm" | "odometerUpdatedAt">,
): string {
  const target: TireSeason = season === "Весна" || season === "Лето" ? "summer" : "winter";
  const label = target === "summer" ? "Летние шины" : "Зимние шины";
  const set = tires.sets.find((s) => s.season === target);
  if (!set) return "Сверьте комплект в гараже, в разделе «Сезонные шины».";
  const { active, mileageKm } = tireSetUsage(set, tires.changeovers, car);
  const title = set.model ? label + " · " + set.model : label;
  const notes = [active ? "по журналу на машине" : "проверьте перед сменой по погоде"];
  if (!active && set.storageLocation) notes.push("хранение — " + set.storageLocation);
  if (mileageKm !== null) {
    notes.push("пробег " + formatOdometerKm(mileageKm));
    if (set.lifespanKm && mileageKm >= set.lifespanKm) notes.push("достигнут указанный ресурс");
  }
  return title + " — " + notes.join(", ") + ".";
}
