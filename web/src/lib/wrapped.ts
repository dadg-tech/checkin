import type { ExpenseSummaryPeriod, MonthlySummaryResponse } from "@shared/types";
import { formatMonthRu } from "./date.ts";
import { formatKopecks, formatOdometerKm } from "./money.ts";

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
const plural = new Intl.PluralRules("ru");
const liters = new Intl.NumberFormat("ru-RU", { useGrouping: "always", maximumFractionDigits: 3 });

function distanceComparison(km: number): string {
  const fraction = km / EQUATOR_KM;
  if (fraction >= 0.45 && fraction < 0.5) return "Почти половина экватора";
  if (fraction >= 0.95 && fraction < 1) return "Почти целый экватор";
  if (fraction >= 1) {
    const laps = fraction.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
    return `Вокруг Земли × ${laps}`;
  }
  const percent = fraction.toLocaleString("ru-RU", { style: "percent", maximumFractionDigits: 1 });
  return fraction < 0.001 ? "Меньше 0,1 % длины экватора" : `${percent} длины экватора`;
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
  const cost = { label: "Расходы", value: formatKopecks(totalKopecks) };
  const distance = distanceKm ? { label: "Пробег", value: formatOdometerKm(distanceKm) } : null;
  const comparison = distanceKm ? distanceComparison(distanceKm) : null;
  const fuel = totalLiters > 0
    ? { label: "Топливо", value: `${liters.format(totalLiters)} л` }
    : { label: "Заправки", value: String(fuelCount) };
  const metrics: WrappedCard["metrics"] = [
    fuel,
    { label: "Мойки", value: String(washes) },
    { label: "Визиты в сервис", value: String(serviceVisitCount) },
    distance ? cost : { label: "Операции", value: String(entryCount) },
  ];

  const title = /^(?:мо[йяёе]|наш[ае]?|тво[йяёе])\s/iu.test(carName) ? carName : `Твоя ${carName}`;
  const text = [
    yearly ? `${title} в ${year} году` : `${title} · ${formatMonthRu(month)}`,
    "",
    ...(distance ? [`🛣 Пройдено ${distance.value}`] : []),
    `⛽ ${totalLiters > 0 ? `${fuel.value} топлива` : counted(fuelCount, "заправка", "заправки", "заправок")}`,
    `🧽 ${counted(washes, "мойка", "мойки", "моек")}`,
    `🔧 ${counted(serviceVisitCount, "визит", "визита", "визитов")} в сервис`,
    `💸 ${cost.value} расходов`,
    ...(!distance ? [`🧾 ${counted(entryCount, "операция", "операции", "операций")}`] : []),
    ...(comparison ? [`🌍 ${comparison}`] : []),
  ].join("\n");

  return {
    title,
    period: yearly ? `${year} год` : formatMonthRu(month),
    hero: distance ?? cost,
    comparison,
    metrics,
    text,
    filename: `checkin-${yearly ? year : month}.png`,
  };
}
