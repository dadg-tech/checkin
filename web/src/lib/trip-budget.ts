import { readingFormat, regional, type RegionalPreferences, kmPerMile, litersPerUnit } from "./regional.ts";
import { locale, t } from "./i18n.ts";
import { parseLitersToMilliLiters, parseRublesToKopecks } from "./money.ts";

export interface TripInputs {
  distance: string;
  consumption: string;
  price: string;
  extras: string;
  people: string;
}

export function tripBudget(input: TripInputs, units: Pick<RegionalPreferences, "distance" | "economy" | "volume"> = regional, region = locale) {
  const { normalize } = readingFormat(region);
  const decimal = (value: string) => normalize(value, "l");
  const distance = decimal(input.distance).match(/^(\d{1,7})(?:[.,](\d{1,3}))?$/);
  const meters = distance ? Number(distance[1]) * 1000 + Number((distance[2] ?? "").padEnd(3, "0")) : 0;
  const rate = parseLitersToMilliLiters(decimal(input.consumption));
  const price = parseRublesToKopecks(decimal(input.price));
  const extras = decimal(input.extras);
  const extraCost = !extras || /^0+([.,]0{1,2})?$/.test(extras) ? 0 : parseRublesToKopecks(extras);
  const people = input.people.trim() || "1";

  if (input.distance.trim() && !meters) return { error: t("trip-budget.enterADistanceAboveZero"), field: "distance" };
  if (input.consumption.trim() && !rate) return { error: t("trip-budget.enterPositiveFuelConsumptionWithUpToThree"), field: "consumption" };
  if (input.price.trim() && !price) return { error: t("trip-budget.enterThePricePerUnitOfFuel"), field: "price" };
  if (extraCost === null) return { error: t("trip-budget.enterExtraCostsOrLeaveBlank"), field: "extras" };
  if (!/^\d+$/.test(people) || !Number.isSafeInteger(Number(people)) || Number(people) < 1) {
    return { error: t("trip-budget.enterTheTotalNumberOfPeopleIncludingThe"), field: "people" };
  }
  if (!meters || !rate || !price) return null;

  // Keep distance and volume as exact fractions until rounding the final price.
  const mile = BigInt(Math.round(kmPerMile * 1e6));
  const nanos = (unit: RegionalPreferences["volume"]) => BigInt(Math.round(litersPerUnit[unit] * 1e9));
  const distanceScaled = BigInt(meters) * (units.distance === "mi" ? mile : 1_000_000n);
  let fuel = distanceScaled;
  let scale = 1_000_000n * BigInt(rate);
  if (units.economy === "l100") {
    fuel *= BigInt(rate);
    scale = 100_000_000_000_000n;
  } else if (units.economy !== "km-l") {
    fuel *= nanos(units.economy === "mpg-us" ? "us" : "uk");
    scale = mile * BigInt(rate) * 1_000_000_000n;
  }
  const divisor = scale * nanos(units.volume);
  const fuelKopecks = (fuel * BigInt(price) * 1_000_000_000n + divisor / 2n) / divisor;
  const total = fuelKopecks + BigInt(extraCost);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return { error: t("trip-budget.amountTooLargeCheckTheNumbers") };

  return {
    liters: Number(fuel) / Number(scale),
    totalKopecks: Number(total),
    shareKopecks: Number(people) > 1 ? Number((total + BigInt(people) / 2n) / BigInt(people)) : null,
  };
}
