import { locale } from "./i18n.ts";
import type { ExpenseExchange } from "@shared/types";
import { formatKopecks, parseRublesToKopecks } from "./money.ts";

export const currencies = ["RUB", "USD", "EUR", "GBP", "CNY", "KZT", "BYN", "GEL", "AMD", "TRY", "AED", "CAD", "AUD", "CHF", "PLN", "UAH", "INR", "BRL", "MXN"] as const;

export function isCurrency(code: unknown): code is typeof currencies[number] {
  return typeof code === "string" && currencies.some(c => c === code);
}

export function parseRateMicros(rate: string): number | null {
  const normalized = rate.trim().replace(",", ".");
  if (!/^\d{1,8}(\.\d{1,6})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  return Number(whole + fraction.padEnd(6, "0")) || null;
}

export function readExchange(currency: string, amount: string, rate: string): ExpenseExchange | null {
  const amountMinor = parseRublesToKopecks(amount);
  const rateMicros = parseRateMicros(rate);
  return isCurrency(currency) && amountMinor && rateMicros ? { currency, amountMinor, rateMicros } : null;
}

export function convertedMinor(exchange: ExpenseExchange): number | null {
  const { amountMinor, rateMicros } = exchange;
  if (!isCurrency(exchange.currency) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > 1e10 ||
      !Number.isSafeInteger(rateMicros) || rateMicros <= 0 || rateMicros >= 1e14) return null;
  const result = (BigInt(amountMinor) * BigInt(rateMicros) + 500000n) / 1000000n;
  return result > 0n && result <= 10000000000n ? Number(result) : null;
}

const rateFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });

export function exchangeLabel(exchange: ExpenseExchange, ledgerCurrency: string): string {
  return `${formatKopecks(exchange.amountMinor, { currency: exchange.currency })} × ${rateFormat.format(exchange.rateMicros / 1e6)} ${ledgerCurrency}/${exchange.currency}`;
}

export function exchangeToKopecks(amount: string, rate: string): number | null {
  const exchange = readExchange("USD", amount, rate);
  return exchange && convertedMinor(exchange);
}
