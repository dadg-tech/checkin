import type { ServiceLog, Supply, SupplyLocation, SupplyUnit } from "@shared/types";
import { parseLitersToMilliLiters } from "./money.ts";

export const SUPPLY_LOCATIONS: Record<SupplyLocation, string> = { garage: "Гараж", trunk: "Багажник" };

export function parseSupplyQuantity(input: string, unit: SupplyUnit): number | null {
  if (unit === "ml") return parseLitersToMilliLiters(input);
  const digits = input.trim();
  const count = Number(digits);
  return /^\d+$/.test(digits) && count > 0 && count <= 9_999_999 ? count : null;
}

type Quantity = Pick<Supply, "unit" | "quantity">;

export function supplyQuantityInput({ unit, quantity }: Quantity): string {
  return unit === "ml" ? String(quantity / 1000).replace(".", ",") : String(quantity);
}

export function formatSupplyQuantity(value: Quantity): string {
  return `${supplyQuantityInput(value)}\u00a0${value.unit === "ml" ? "л" : "шт."}`;
}

export function formatUsedSupplies(items: ServiceLog["supplies"]): string {
  if (!items?.length) return "";
  return "Со склада · " + items.map((item) => `${item.name} × ${formatSupplyQuantity(item)}`).join(", ");
}

export function serviceDeletionMessage(log: ServiceLog): string {
  return [
    "Удалить работу вместе с её гарантиями и файлами?",
    log.supplies?.length && "Расходники вернутся на склад.",
    log.expenseId !== null && "Связанный расход сохранится.",
  ].filter(Boolean).join(" ");
}
