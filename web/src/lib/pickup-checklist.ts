import { t } from "./i18n.ts";
export interface PickupSafetyCheck {
  id: string;
  label: string;
  hint: string;
}

export const pickupSafetyChecks = [
  { id: "fluids", label: t("pickup-checklist.fluidLevelsChecked"), hint: t("pickup-checklist.oilCoolantBrakeFluid") },
  { id: "wheels", label: t("pickup-checklist.wheelBoltTorqueChecked"), hint: t("pickup-checklist.useATorqueWrenchOrAskTheMechanic") },
  { id: "old_parts", label: t("pickup-checklist.removedPartsShown"), hint: t("pickup-checklist.photographTheRemovedPartsForYourRecords") },
  { id: "cleanliness", label: t("pickup-checklist.noNewExteriorOrInteriorDamage"), hint: t("pickup-checklist.paintworkWheelsSteeringWheelSeats") },
] as const satisfies readonly PickupSafetyCheck[];

export function buildPickupSummary(state: readonly { label: string; checked: boolean }[]) {
  const failedLabels = state.filter(item => !item.checked).map(item => item.label);
  return {
    completedCount: state.length - failedLabels.length,
    totalCount: state.length,
    allDone: failedLabels.length === 0,
    failedLabels,
    noteText: failedLabels.length ? [t("pickup-checklist.itemsToCheckAtWorkshopPickup"), ...failedLabels.map(label => "• " + label)].join("\n") : "",
  };
}
