import { locale, t } from "./i18n.ts";
import { consumptionValue, distanceFactor, litersPerUnit, regional, toMetric, volumeFactor } from "./regional.ts";

const MAX_AMOUNT_KOPECKS = 100_000_000_00;
const MAX_ODOMETER_KM = 9_999_999;
const MAX_LITERS = 9_999.999;

export function isMoneyRefund(expense: { isRefund?: boolean; refundOfExpenseId?: number | null }) {
  return Boolean(expense.isRefund || expense.refundOfExpenseId);
}

export function signedMoneyAmount(expense: { amountKopecks: number; isRefund?: boolean; refundOfExpenseId?: number | null }) {
  return isMoneyRefund(expense) ? -Math.abs(expense.amountKopecks) : expense.amountKopecks;
}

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

// The web app mounts one car workspace per document. Cross-car views pass an explicit currency.
let workspaceCurrency = "RUB";
export const currentCurrency = () => workspaceCurrency;
export function setWorkspaceCurrency(code: string) {
  workspaceCurrency = code;
}

export function ledgerLabel(label: string): string {
  const currency = currentCurrency();
  if (currency === "RUB") return label;
  return label.replaceAll("₽", currency).replaceAll("рублях", currency).replace(/rou?bles/g, currency);
}

type MoneyOptions = { alwaysShowKopecks?: boolean; currency?: string };
const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
const fractional = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatKopecks(kopecks: number, options?: MoneyOptions): string {
  const safe = Math.trunc(kopecks);
  const code = options?.currency ?? currentCurrency();
  const abs = Math.abs(safe);
  const value = (abs % 100 || options?.alwaysShowKopecks ? fractional : whole).format(abs / 100);
  return `${safe < 0 ? "−" : ""}${value}\u00A0${code === "RUB" ? "₽" : code}`;
}

// Allow wrapping between thousands groups while keeping the ruble sign attached.
export function formatWrappableKopecks(kopecks: number, options?: MoneyOptions): string {
  return formatKopecks(kopecks, options).replace(/\u00A0(?=\d)/g, " ");
}

export function formatSignedKopecks(deltaKopecks: number): string {
  if (deltaKopecks === 0) {
    return ledgerLabel("0 ₽");
  }
  const abs = Math.abs(deltaKopecks);
  return `${deltaKopecks > 0 ? "+" : "−"}${formatKopecks(abs)}`;
}

export function formatSignedPercent(deltaPercent: number): string;
export function formatSignedPercent(deltaPercent: number | null): string | null;
export function formatSignedPercent(deltaPercent: number | null): string | null {
  if (deltaPercent === null) {
    return null;
  }
  if (deltaPercent === 0 || !Number.isFinite(deltaPercent)) {
    return "0%";
  }
  return `${deltaPercent > 0 ? "+" : "−"}${Math.abs(deltaPercent)}%`;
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

export type GallonReading = { unit: "us" | "uk"; quantity?: number };

// Retain the original pump reading for price calculations before ml rounding.
function fuelRatio(ml: number, gallons?: GallonReading): [bigint, bigint] {
  if (!gallons) return [BigInt(ml), 1000n];
  const { quantity, unit } = gallons;
  if (quantity && toMetric(String(quantity), unit) === String(ml / 1000)) {
    return [BigInt(Math.round(quantity * 10000)), 10000n];
  }
  return [BigInt(ml) * 1000000n, BigInt(Math.round(litersPerUnit[unit] * 1e9))];
}

export function computePricePerLiterKopecks(
  amountKopecks: number,
  litersInput: string | number,
  gallons?: GallonReading,
): number | null {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    return null;
  }
  const litersStr = typeof litersInput === "number" ? String(litersInput) : litersInput;
  const milliLiters = parseLitersToMilliLiters(litersStr);
  if (milliLiters === null) {
    return null;
  }

  const [denominator, scale] = fuelRatio(milliLiters, gallons);
  const numerator = BigInt(amountKopecks) * scale;
  const rounded = (numerator + denominator / 2n) / denominator;
  const result = Number(rounded);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

export function computeFuelAmountKopecks(priceInput: string, litersInput: string, gallons?: GallonReading): number | null {
  const price = parseRublesToKopecks(priceInput);
  const ml = parseLitersToMilliLiters(litersInput);
  if (price === null || ml === null) return null;
  const [quantity, scale] = fuelRatio(ml, gallons);
  const rounded = (BigInt(price) * quantity + scale / 2n) / scale;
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

const distanceFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: regional.distance === "mi" ? 1 : 0 });
const volumeFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
const economyFormat = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });

export function formatOdometerKm(km: number): string {
  const value = Math.max(0, Math.trunc(km)) / distanceFactor;
  const unit = regional.distance === "mi" ? t("money.mi") : t("money.km");
  return `${distanceFormat.format(value)}\u00A0${unit}`;
}

export function volumeUnit(volume = regional.volume) {
  return volume === "l" ? t("money.l") : volume === "us" ? "US gal" : "UK gal";
}

export function formatLiters(liters: number): string {
  const unit = volumeUnit();
  return `${volumeFormat.format(liters / volumeFactor)}\u00A0${unit}`;
}

export function formatConsumption(avgLitersPer100Km: number): string {
  return formatEconomy(consumptionValue(avgLitersPer100Km));
}

export function formatEconomy(value: number | null): string {
  if (value === null) return "—";
  return `${economyFormat.format(value)}\u00A0${economyUnit()}`;
}

export function economyUnit() {
  return {
    l100: t("money.l100Km"),
    "km-l": t("money.kmL"),
    "mpg-uk": "MPG (UK)",
    "mpg-us": "MPG (US)",
  }[regional.economy];
}

export function distanceLabel(label: string) {
  return regional.distance === "km" ? label : label.replace(/км|\bkm\b/u, t("money.mi2"));
}

export function volumeLabel() {
  return regional.volume === "l" ? t("money.liters") : regional.volume === "us" ? t("money.usGallons") : t("money.imperialGallons");
}
