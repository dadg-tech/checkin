import assert from "node:assert/strict";
import test from "node:test";
import type { MaintenanceItem } from "@shared/types";
import { documentKind, plannedDocument } from "./DocumentsPolicy.ts";

const item = (id: number, title: string, dueDate: string | null) => ({ id, title, dueDate, kind: "document" }) as MaintenanceItem;

test("plan documents match the insurance and licence cards by title", () => {
  assert.equal(documentKind("Полис ОСАГО"), "osago");
  assert.equal(documentKind("Водительское удостоверение"), "license");
  assert.equal(documentKind("Права"), "license");
  assert.equal(documentKind("Driver's license"), "license");
  assert.equal(documentKind("Диагностическая карта"), null);
  assert.equal(documentKind("Правая фара"), null);
});

test("the latest dated document fills an empty card", () => {
  const items = [item(1, "ОСАГО", "2026-01-10"), item(2, "ОСАГО новый", "2027-01-10"), item(3, "ОСАГО", null), item(4, "КАСКО", "2028-01-01")];
  assert.equal(plannedDocument("osago", items)?.id, 2);
  assert.equal(plannedDocument("license", items), undefined);
});
