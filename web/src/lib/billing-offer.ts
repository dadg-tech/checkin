import type { BillingDuration } from "@shared/types";
import { language } from "./i18n.ts";

export function billingDuration(duration: BillingDuration, lang = language): string {
  return new Intl.NumberFormat(lang, {
    style: "unit",
    unit: duration.unit,
    unitDisplay: "long",
  }).format(duration.count);
}
