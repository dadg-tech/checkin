import type { CarResponse, MarketModel, MarketPoint } from "@shared/types";
import { formatSignedKopecks } from "./stage4.ts";

export function suggestMarketSelection(car: Pick<CarResponse, "name" | "spec">, models: MarketModel[]) {
  const yearPattern = /\b(?:19|20)\d{2}\b/g;
  const fullName = `${car.name} ${car.spec}`;
  const years = new Set(fullName.match(yearPattern));
  const year = years.size === 1 ? [...years][0]! : "";
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-zа-яё0-9]/g, "");
  const names = new Set([car.name, car.spec, fullName].map((text) => normalize(text.replace(yearPattern, ""))));
  const matches = models.filter((model) => names.has(normalize(model.make + model.name)) ||
    names.has(normalize(model.id)) || (model.id.startsWith("vaz/") && names.has(normalize("Lada" + model.name))));
  const model = matches.length === 1 ? matches[0] : undefined;
  return { make: model?.make ?? "", modelId: model?.id ?? "", year };
}

export function marketChange(first: number, last: number): string {
  const difference = last - first;
  if (difference === 0) return "Без изменений";
  const base = BigInt(first);
  const tenths = (BigInt(Math.abs(difference)) * 1000n + base / 2n) / base;
  const percent = tenths ? `${difference > 0 ? "+" : "−"}${Number(tenths) / 10}%`.replace(".", ",") : "менее 0,1%";
  return `${formatSignedKopecks(difference)} · ${percent}`;
}

export function marketPlot(months: MarketPoint[]) {
  const positions = months.map(({ month }) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)));
  const prices = months.map((point) => point.priceKopecks);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const span = positions.at(-1)! - positions[0]!;
  const plot = positions.map((position, i) => ({
    x: span ? 4 + (position - positions[0]!) * 292 / span : 150,
    y: high === low ? 42 : 6 + (high - prices[i]!) * 72 / (high - low),
    connected: i > 0 && position === positions[i - 1]! + 1,
  }));
  return { plot, low, high };
}
