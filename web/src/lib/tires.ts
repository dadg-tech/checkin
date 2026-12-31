import type { CarResponse, Expense, TireChangeover, TireSet } from "@shared/types";
import { isMoneyRefund } from "./money.ts";

type TireOdometer = Pick<CarResponse, "odometerKm" | "odometerUpdatedAt">;

export function matchesTirePurchase(
  item: Pick<Expense, "id" | "date" | "category" | "createdBy" | "isRefund" | "refundOfExpenseId">,
  date: string, userId: number, otherPurchase?: number | null,
) {
  return item.date === date && item.id !== otherPurchase && !isMoneyRefund(item) &&
    (!item.createdBy || item.createdBy.id === userId) &&
    (item.category === "service" || item.category === "other" || item.category === "tires");
}

export function tireSetUsage(
  set: TireSet,
  changeovers: readonly TireChangeover[],
  car: TireOdometer,
): { active: boolean; mileageKm: number | null } {
  let mileageKm: number | null = null;
  let active = false;
  let newer: TireChangeover | undefined;
  for (const change of changeovers) {
    const next = newer;
    newer = change;
    if (change.season !== set.season || (set.purchaseDate && change.date < set.purchaseDate)) {
      continue;
    }
    let endKm = next?.odometerKm ?? change.odometerKm;
    if (!next) {
      active = true;
      if (car.odometerUpdatedAt && car.odometerUpdatedAt >= change.date) {
        endKm = Math.max(endKm, car.odometerKm);
      }
    }
    mileageKm = (mileageKm ?? 0) + endKm - change.odometerKm;
  }
  return { active, mileageKm };
}
