import { t } from "./i18n.ts";
import type { ServiceLog, Supply, SupplyLocation, SupplyUnit } from "@shared/types";
import { parseLitersToMilliLiters } from "./money.ts";

export const SUPPLY_LOCATIONS: Record<SupplyLocation, string> = { garage: t("supplies.garage"), trunk: t("supplies.trunk") };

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
  return t(`${supplyQuantityInput(value)}\u00a0${value.unit === "ml" ? "л" : "шт."}`, `${supplyQuantityInput(value)}\u00a0${value.unit === "ml" ? "L" : "pcs"}`);
}

export function formatUsedSupplies(items: ServiceLog["supplies"]): string {
  if (!items?.length) return "";
  return t("supplies.fromStock") + items.map((item) => `${item.name} × ${formatSupplyQuantity(item)}`).join(", ");
}

export function serviceDeletionMessage(log: ServiceLog): string {
  return [
    t("supplies.deleteThisServiceAndItsWarrantiesAndFiles"),
    log.supplies?.length && t("supplies.suppliesWillReturnToStock"),
    log.expenseId !== null && t("supplies.theLinkedExpenseWillStayInTheLog"),
  ].filter(Boolean).join(" ");
}
