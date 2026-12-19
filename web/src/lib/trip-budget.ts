import { parseLitersToMilliLiters, parseRublesToKopecks } from "./money.ts";

export interface TripInputs {
  distance: string;
  consumption: string;
  price: string;
  extras: string;
  people: string;
}

export function tripBudget(input: TripInputs) {
  const distance = input.distance.replace(/\s/g, "").match(/^(\d{1,7})(?:[.,](\d{1,3}))?$/);
  const meters = distance ? Number(distance[1]) * 1000 + Number((distance[2] ?? "").padEnd(3, "0")) : 0;
  const rate = parseLitersToMilliLiters(input.consumption);
  const price = parseRublesToKopecks(input.price);
  const extras = input.extras.trim();
  const extraCost = !extras || /^0+([.,]0{1,2})?$/.test(extras) ? 0 : parseRublesToKopecks(extras);
  const people = input.people.trim() || "1";

  if (input.distance.trim() && !meters) return { error: "Укажите расстояние больше нуля.", field: "distance" };
  if (input.consumption.trim() && !rate) return { error: "Укажите расход больше нуля, до трёх знаков после запятой.", field: "consumption" };
  if (input.price.trim() && !price) return { error: "Укажите цену за литр в рублях и копейках.", field: "price" };
  if (extraCost === null) return { error: "Укажите доплаты в рублях и копейках или оставьте поле пустым.", field: "extras" };
  if (!/^\d+$/.test(people) || !Number.isSafeInteger(Number(people)) || Number(people) < 1) {
    return { error: "Укажите целое число людей, включая водителя.", field: "people" };
  }
  if (!meters || !rate || !price) return null;

  // Metres × millilitres/100 km. Round to kopecks only after multiplying by the price.
  const fuel = BigInt(meters) * BigInt(rate);
  const fuelKopecks = (fuel * BigInt(price) + 50_000_000n) / 100_000_000n;
  const total = fuelKopecks + BigInt(extraCost);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return { error: "Слишком большая сумма. Проверьте числа." };

  return {
    liters: Number(fuel) / 100_000_000,
    totalKopecks: Number(total),
    shareKopecks: Number(people) > 1 ? Number((total + BigInt(people) / 2n) / BigInt(people)) : null,
  };
}
