import merchants from "../../../server/internal/banknotice/merchants.json" with { type: "json" };
import type { ExpenseCategory } from "@shared/types";

export function matchMerchant(raw: string): { name: string; category: ExpenseCategory } | null {
  const label = " " + raw.toUpperCase().replaceAll("Ё", "Е").replace(/[^A-ZА-Я0-9]+/gu, " ") + " ";
  const found = merchants.find(({ aliases }) => aliases.some((alias) => label.includes(" " + alias + " ")));
  return found ? { name: found.name, category: found.category as ExpenseCategory } : null;
}
