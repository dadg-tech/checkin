import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExpenseTemplate } from "../../../shared/types.ts";
import { selectQuickTemplates } from "./quick-templates.ts";

function makeTemplate(overrides: Partial<ExpenseTemplate> & Pick<ExpenseTemplate, "id">): ExpenseTemplate {
  return {
    name: `Пресет ${overrides.id}`,
    category: "wash",
    amountKopecks: 50000,
    liters: null,
    comment: "",
    useCount: 0,
    lastUsedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("selectQuickTemplates", () => {
  it("caps the strip at four presets by default", () => {
    const templates = Array.from({ length: 6 }, (_, index) =>
      makeTemplate({ id: index + 1, useCount: index }),
    );
    assert.deepEqual(selectQuickTemplates(templates).map((item) => item.id), [6, 5, 4, 3]);
  });

  it("prefers presets with a positive amount over more frequently used ones without", () => {
    const templates = [
      makeTemplate({ id: 1, amountKopecks: null, useCount: 40 }),
      makeTemplate({ id: 2, amountKopecks: 0, useCount: 30 }),
      makeTemplate({ id: 3, amountKopecks: 30000, useCount: 1 }),
      makeTemplate({ id: 4, amountKopecks: 50000, useCount: 0 }),
    ];
    assert.deepEqual(selectQuickTemplates(templates).map((item) => item.id), [3, 4, 1, 2]);
  });

  it("orders by useCount, then most recent use, then id", () => {
    const templates = [
      makeTemplate({ id: 9, useCount: 2, lastUsedAt: "2026-03-01T10:00:00Z" }),
      makeTemplate({ id: 4, useCount: 5, lastUsedAt: null }),
      makeTemplate({ id: 7, useCount: 2, lastUsedAt: null }),
      makeTemplate({ id: 2, useCount: 2, lastUsedAt: "2026-03-05T10:00:00Z" }),
      makeTemplate({ id: 1, useCount: 5, lastUsedAt: "2026-02-01T10:00:00Z" }),
    ];
    assert.deepEqual(selectQuickTemplates(templates, 5).map((item) => item.id), [1, 4, 2, 9, 7]);
  });

  it("returns empty array when given empty list or zero max", () => {
    assert.deepEqual(selectQuickTemplates([]), []);
    assert.deepEqual(selectQuickTemplates([makeTemplate({ id: 1 })], 0), []);
  });
});
