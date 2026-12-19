import { t } from "./i18n.ts";

const MAX_AMOUNT_KOPECKS = 100_000_000_00;
const MAX_ODOMETER_KM = 9_999_999;
const MAX_LITERS = 9_999.999;

export function parseRublesToKopecks(input: string): number | null {
  const cleaned = input
    .trim()
    .replace(/[\s\u00A0\u202F_]+/g, "")
    .replace(",", ".");

  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }

  const [rublesPart = "0", kopecksPart = ""] = cleaned.split(".");
  if (rublesPart.length > 10) {
    return null;
  }

  const rubles = Number.parseInt(rublesPart, 10);
  const kopecks = kopecksPart.length === 0 ? 0 : Number.parseInt(kopecksPart.padEnd(2, "0"), 10);
  const total = rubles * 100 + kopecks;

  if (total <= 0 || total > MAX_AMOUNT_KOPECKS) {
    return null;
  }

  return total;
}

export function formatKopecks(kopecks: number, options?: { alwaysShowKopecks?: boolean }): string {
  const safe = Math.trunc(kopecks);
  const sign = safe < 0 ? "−" : "";
  const abs = Math.abs(safe);
  const rubles = Math.floor(abs / 100);
  const kop = abs % 100;
  const rublesGrouped = String(rubles).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");

  if (kop === 0 && !options?.alwaysShowKopecks) {
    return `${sign}${rublesGrouped}\u00A0₽`;
  }
  return `${sign}${rublesGrouped}${t(",", ".")}${String(kop).padStart(2, "0")}\u00A0₽`;
}

// Allow wrapping between thousands groups while keeping the ruble sign attached.
export function formatWrappableKopecks(kopecks: number, options?: { alwaysShowKopecks?: boolean }): string {
  return formatKopecks(kopecks, options).replace(/\u00A0(?=\d)/g, " ");
}

export function kopecksToInputString(kopecks: number): string {
  const abs = Math.abs(Math.trunc(kopecks));
  const rubles = Math.floor(abs / 100);
  const kop = abs % 100;
  if (kop === 0) {
    return String(rubles);
  }
  return `${rubles}.${String(kop).padStart(2, "0")}`;
}

export function parseLitersToMilliLiters(input: string): number | null {
  const cleaned = input
    .trim()
    .replace(/[\s\u00A0\u202F]+/g, "")
    .replace(",", ".");

  if (!/^\d+(?:\.\d{1,3})?$/.test(cleaned)) {
    return null;
  }

  const [wholePart = "0", fracPart = ""] = cleaned.split(".");
  if (wholePart.length > 5) {
    return null;
  }

  const whole = Number.parseInt(wholePart, 10);
  const milli = fracPart.length === 0 ? 0 : Number.parseInt(fracPart.padEnd(3, "0"), 10);
  const totalMilli = whole * 1000 + milli;

  if (totalMilli <= 0 || totalMilli > MAX_LITERS * 1000) {
    return null;
  }

  return totalMilli;
}

export function parseLiters(input: string): number | null {
  const milli = parseLitersToMilliLiters(input);
  if (milli === null) {
    return null;
  }
  return milli / 1000;
}

export function computePricePerLiterKopecks(
  amountKopecks: number,
  litersInput: string | number,
): number | null {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    return null;
  }
  const litersStr = typeof litersInput === "number" ? String(litersInput) : litersInput;
  const milliLiters = parseLitersToMilliLiters(litersStr);
  if (milliLiters === null) {
    return null;
  }

  const numerator = BigInt(amountKopecks) * 1000n;
  const denominator = BigInt(milliLiters);
  const rounded = (numerator + denominator / 2n) / denominator;
  const result = Number(rounded);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

export function computeFuelAmountKopecks(priceInput: string, litersInput: string): number | null {
  const price = parseRublesToKopecks(priceInput);
  const ml = parseLitersToMilliLiters(litersInput);
  if (price === null || ml === null) return null;
  const rounded = (BigInt(price) * BigInt(ml) + 500n) / 1000n;
  return rounded > 0n && rounded <= BigInt(MAX_AMOUNT_KOPECKS) ? Number(rounded) : null;
}

export function parseOdometerKm(input: string): number | null {
  const cleaned = input.trim().replace(/[\s\u00A0\u202F]+/g, "");
  if (!/^\d+$/.test(cleaned)) {
    return null;
  }
  const value = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_ODOMETER_KM) {
    return null;
  }
  return value;
}

export function formatOdometerKm(km: number): string {
  const safe = Math.max(0, Math.trunc(km));
  const grouped = String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return `${grouped}\u00A0${t("км", "km")}`;
}

export function formatLiters(liters: number): string {
  const rounded = Math.round(liters * 100) / 100;
  const str = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2).replace(/0+$/, "").replace(".", t(",", "."));
  return `${str}\u00A0${t("л", "L")}`;
}

export function formatConsumption(avgLitersPer100Km: number): string {
  return `${avgLitersPer100Km.toFixed(1).replace(".", t(",", "."))}\u00A0${t("л/100", "L/100")}\u00A0${t("км", "km")}`;
}
