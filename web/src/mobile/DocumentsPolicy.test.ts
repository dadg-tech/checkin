import assert from "node:assert/strict";
import test from "node:test";
import type { InsurancePolicy } from "@shared/types";
import { currentOsago, deadlineProgress, deadlineTermStart, documentOsagoCoverage, nextOsago } from "./DocumentsPolicy.ts";

const expired: InsurancePolicy = {
  id: 1, kind: "osago", startDate: "2025-12-01", endDate: "2026-11-30",
  company: "", policyNumber: "", premiumKopecks: null, notes: "", createdAt: "", updatedAt: "",
};
const next: InsurancePolicy = { ...expired, id: 2, startDate: "2026-12-12", endDate: "2027-12-11" };

test("deadline progress follows the whole term and clamps before and after it", () => {
  const start = "2026-01-01";
  const end = "2026-07-20";
  assert.equal(deadlineProgress(start, end, "2025-12-31"), 0);
  assert.equal(deadlineProgress(start, end, start), 0);
  assert.equal(deadlineProgress(start, end, "2026-04-11"), .5);
  assert.equal(deadlineProgress(start, end, end), 1);
  assert.equal(deadlineProgress(start, end, "2026-07-21"), 1);
});

test("a missing start uses the last calendar year including leap days", () => {
  assert.equal(deadlineProgress(undefined, "2030-05-20", "2026-05-20"), 0);
  assert.equal(deadlineProgress(null, "2024-02-29", "2023-02-28"), 0);
  assert.equal(deadlineProgress(null, "2024-02-29", "2024-02-28"), 365 / 366);
  assert.equal(deadlineProgress(undefined, "2025-02-28", "2024-02-29"), 1 / 366);
});

test("document plan intervals stop at the last valid day of the starting month", () => {
  assert.equal(deadlineTermStart("2024-03-31", 1), "2024-02-29");
  assert.equal(deadlineTermStart("2026-08-31", 6), "2026-02-28");
  assert.equal(deadlineTermStart("2026-03-01", 18), "2024-09-01");
  assert.equal(deadlineTermStart("2026-03-01", null), "2025-03-01");
  assert.equal(deadlineTermStart("2026-03-01", 0), "2025-03-01");
});

test("unknown deadlines and malformed or nonpositive terms have no progress", () => {
  const today = "2026-02-01";
  assert.equal(deadlineProgress(null, null, today), null);
  assert.equal(deadlineProgress(today, undefined, today), null);
  assert.equal(deadlineProgress(null, "2026-02-29", today), null);
  assert.equal(deadlineProgress("2025-02-30", today, today), null);
  assert.equal(deadlineProgress(null, today, "invalid"), null);
  assert.equal(deadlineProgress(today, today, today), null);
  assert.equal(deadlineProgress("2026-02-02", today, today), null);
});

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
