import assert from "node:assert/strict";
import test from "node:test";
import type { InsurancePolicy } from "@shared/types";
import { currentOsago, documentOsagoCoverage, nextOsago } from "./DocumentsPolicy.ts";

const expired: InsurancePolicy = {
  id: 1, kind: "osago", startDate: "2025-12-01", endDate: "2026-11-30",
  company: "", policyNumber: "", premiumKopecks: null, notes: "", createdAt: "", updatedAt: "",
};
const next: InsurancePolicy = { ...expired, id: 2, startDate: "2026-12-12", endDate: "2027-12-11" };

test("future OSAGO does not conceal a gap or supply today's expiry date", () => {
  const today = "2026-12-10";
  assert.deepEqual(documentOsagoCoverage([next], null, today), { endDate: null, primary: next, afterGap: next });
  assert.equal(documentOsagoCoverage([], null, today).afterGap, undefined);
  assert.equal(documentOsagoCoverage([next], null, next.startDate).afterGap, undefined);
  assert.equal(currentOsago([expired, next], today), expired);
  assert.equal(currentOsago([next], today), undefined);
  assert.equal(nextOsago([{ ...next, id: 3, startDate: "2027-01-01" }, expired, next], today), next);
});

test("OSAGO covers both boundary dates and ignores other insurance", () => {
  const policies: InsurancePolicy[] = [next, expired, { ...next, id: 3, kind: "kasko", startDate: "2026-01-01" }];
  assert.equal(currentOsago(policies, expired.endDate), expired);
  assert.equal(currentOsago(policies, next.startDate), next);
});

test("expired legacy OSAGO puts the coverage gap on the future policy shown in documents", () => {
  const today = "2026-12-10";
  const legacy = "2026-12-01";
  const gap = documentOsagoCoverage([next], legacy, today);
  assert.deepEqual(gap, { endDate: legacy, primary: next, afterGap: next });

  const activeLegacy = documentOsagoCoverage([next], "2026-12-11", today);
  assert.deepEqual(activeLegacy, { endDate: "2026-12-11", primary: undefined, afterGap: undefined });
});
