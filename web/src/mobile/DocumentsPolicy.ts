import type { InsurancePolicy } from "@shared/types";

export function currentOsago(policies: readonly InsurancePolicy[] | undefined, today: string) {
  let active: InsurancePolicy | undefined;
  let future: InsurancePolicy | undefined;
  let expired: InsurancePolicy | undefined;
  for (const policy of policies ?? []) {
    if (policy.kind !== "osago") continue;
    if (policy.startDate > today) {
      if (!future || policy.startDate < future.startDate) future = policy;
    } else if (policy.endDate < today) {
      if (!expired || policy.endDate > expired.endDate) expired = policy;
    } else if (!active || policy.endDate > active.endDate) active = policy;
  }
  return active ?? future ?? expired;
}
