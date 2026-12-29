import type { TransferOfferScope } from "@shared/types";
import { locale, t, type MessageKey } from "./i18n.ts";

export const defaultTransferScope: TransferOfferScope = {
  includeServiceHistory: true,
  includeMaintenancePlan: false,
  includeParts: false,
  includeWarranties: false,
  includeAmounts: false,
  includeNotes: false,
};

export const transferScopeLabels = {
  includeServiceHistory: "OwnershipTransfer.serviceHistory",
  includeMaintenancePlan: "OwnershipTransfer.maintenancePlan",
  includeParts: "OwnershipTransfer.parts",
  includeWarranties: "OwnershipTransfer.warranties",
  includeAmounts: "OwnershipTransfer.amounts",
  includeNotes: "OwnershipTransfer.notes",
} as const satisfies Record<keyof TransferOfferScope, MessageKey>;

export const transferScopeFields = Object.keys(transferScopeLabels) as (keyof TransferOfferScope)[];

export function transferScopeText(scope: TransferOfferScope) {
  const included = transferScopeFields.filter(field => scope[field]).map(field => t(transferScopeLabels[field]));
  return included.length > 0 ? included.join(" · ") : t("OwnershipTransfer.carOnly");
}

const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

export function transferExpiry(expiresAt: string) {
  return t("OwnershipTransfer.expires", { date: dateTime.format(new Date(expiresAt)) });
}
