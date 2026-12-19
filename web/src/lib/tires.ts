import type { CarResponse, TireChangeover, TireSet } from "@shared/types";

type TireOdometer = Pick<CarResponse, "odometerKm" | "odometerUpdatedAt">;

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
