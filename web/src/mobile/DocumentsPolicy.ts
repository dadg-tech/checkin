import type { InsurancePolicy } from "@shared/types";

export function currentOsago(policies: readonly InsurancePolicy[] | undefined, today: string) {
  let latest: InsurancePolicy | undefined;
  for (const policy of policies ?? []) {
    if (policy.kind !== "osago" || policy.startDate > today) continue;
    if (!latest || policy.endDate > latest.endDate) latest = policy;
  }
  return latest;
}

export function nextOsago(policies: readonly InsurancePolicy[] | undefined, today: string) {
  let next: InsurancePolicy | undefined;
  for (const policy of policies ?? []) {
    if (policy.kind !== "osago" || policy.startDate <= today) continue;
    if (!next || policy.startDate < next.startDate) next = policy;
  }
  return next;
}

export function documentOsagoCoverage(policies: readonly InsurancePolicy[] | undefined, legacyExpiry: string | null | undefined, today: string) {
  const current = currentOsago(policies, today);
  const upcoming = nextOsago(policies, today);
  const endDate = current?.endDate ?? legacyExpiry;
  return {
    endDate,
    primary: current ?? (endDate && endDate >= today ? undefined : upcoming),
    afterGap: upcoming && (!endDate || endDate < today) ? upcoming : undefined,
  };
}
