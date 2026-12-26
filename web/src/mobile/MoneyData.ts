import type { ExpenseCategory } from "@shared/types";
import { formatExpenseDateRu } from "../lib/date.ts";
import { locale, t } from "../lib/i18n.ts";

export const moneyCategories = {
  fuel: { key: "fuel", label: t("MoneyData.fuel"), glyph: "fuel", color: "var(--cat-fuel)" },
  service: { key: "service", label: t("MoneyData.service"), glyph: "wrench", color: "var(--cat-service)" },
  wash: { key: "wash", label: t("MoneyData.carWash"), glyph: "drop", color: "var(--cat-wash)" },
  parking: { key: "parking", label: t("MoneyData.parking"), glyph: "parking", color: "var(--cat-parking)" },
  insurance: { key: "insurance", label: t("MoneyData.insurance"), glyph: "shield", color: "var(--cat-insurance)" },
  tires: { key: "tires", label: t("MoneyData.tires"), glyph: "tires", color: "var(--cat-tires)" },
  other: { key: "expense", label: t("MoneyData.other"), glyph: "tag", color: "var(--cat-other)" },
} as const satisfies Record<ExpenseCategory, { key: string; label: string; glyph: string; color: string }>;

const monthFormat = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
const plurals = new Intl.PluralRules(t("MoneyData.en"));
const countFormat = new Intl.NumberFormat(locale);

export function moneyMonth(month: string, style?: "short" | "heading") {
  const label = monthFormat.format(new Date(`${month}-01T12:00:00Z`));
  if (style === "short") return label.slice(0, 3);
  const name = style === "heading" ? label.charAt(0).toLocaleUpperCase(locale) + label.slice(1) : label;
  return `${name} ${month.slice(0, 4)}`;
}

export function moneyDay(day: string, today: string, precision?: "month" | "day") {
  if (precision === "month") return moneyMonth(day.slice(0, 7));
  return day === today ? t("MoneyData.today") : formatExpenseDateRu(day, precision, Number(today.slice(0, 4))).replace(/\.$/, "");
}

export function moneyOperationCount(count: number) {
  const word = plurals.select(count);
  return `${countFormat.format(count)} ${word === "one" ? t("MoneyData.operation") : word === "few" ? t("MoneyData.operations") : t("MoneyData.operations2")}`;
}

export function isMoneyRefund(expense: { isRefund?: boolean; refundOfExpenseId?: number | null }) {
  return Boolean(expense.isRefund || expense.refundOfExpenseId);
}

export function signedMoneyAmount(expense: { amountKopecks: number; isRefund?: boolean; refundOfExpenseId?: number | null }) {
  return isMoneyRefund(expense) ? -Math.abs(expense.amountKopecks) : expense.amountKopecks;
}

export function normalizeMoneySearch(value: string) {
  return value.toLowerCase().replaceAll("ё", "е")
    .replace(/аи[\s\-‐‑‒–—−]*(?=\d)/g, "аи")
    .replace(/(\d)[ \u00a0\u202f]+(?=\d{3}(?:\D|$))/g, "$1")
    .replace(/(\d),(?=\d)/g, "$1.")
    .replace(/\s+/g, " ").trim();
}
