import test from "node:test";
import assert from "node:assert/strict";
import { buildPickupSummary, pickupSafetyChecks } from "./pickup-checklist.ts";

test("приёмка учитывает работы и обязательные проверки", () => {
  const items = [
    { label: "Замена масла", checked: true },
    ...pickupSafetyChecks.map(check => ({ label: check.label, checked: check.id !== "old_parts" })),
  ];
  const summary = buildPickupSummary(items);
  assert.equal(summary.completedCount, 4);
  assert.equal(summary.totalCount, 5);
  assert.equal(summary.allDone, false);
  assert.deepEqual(summary.failedLabels, ["Старые снятые детали показаны"]);
  assert.match(summary.noteText, /• Старые снятые детали показаны/);
  const done = buildPickupSummary(items.map(item => ({ ...item, checked: true })));
  assert.equal(done.allDone, true);
  assert.equal(done.noteText, "");
});
