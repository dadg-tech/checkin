import assert from "node:assert/strict";
import test from "node:test";
import type { ExpenseCategory } from "@shared/types";
import {
  createEmptyTemplateDraft,
  previewTemplateDueDate,
  validateTemplateDraft,
} from "./templates.ts";

test("validateTemplateDraft validates minimal and full templates", () => {
  const minimal = validateTemplateDraft({
    ...createEmptyTemplateDraft("parking"),
    name: "  Парковка центр  ",
  });
  assert.equal(minimal.ok, true);
  if (minimal.ok) {
    assert.deepEqual(minimal.payload, {
      name: "Парковка центр",
      category: "parking",
      amountKopecks: null,
      liters: null,
      comment: "",
    });
  }

  const full = validateTemplateDraft({
    name: "АЗС Лукойл 95",
    category: "fuel",
    amountInput: "3 200,50",
    litersInput: "42,5",
    comment: "  Лукойл АИ-95  ",
  });
  assert.equal(full.ok, true);
  if (full.ok) {
    assert.deepEqual(full.payload, {
      name: "АЗС Лукойл 95",
      category: "fuel",
      amountKopecks: 320050,
      liters: 42.5,
      comment: "Лукойл АИ-95",
    });
  }
});

test("validateTemplateDraft reports field errors for invalid inputs", () => {
  const emptyName = validateTemplateDraft({
    ...createEmptyTemplateDraft("wash"),
    name: "   ",
  });
  assert.equal(emptyName.ok, false);
  if (!emptyName.ok) assert.equal(emptyName.field, "name");

  const longName = validateTemplateDraft({
    ...createEmptyTemplateDraft("wash"),
    name: "а".repeat(61),
  });
  assert.equal(longName.ok, false);
  if (!longName.ok) assert.equal(longName.field, "name");

  const badCategory = validateTemplateDraft({
    ...createEmptyTemplateDraft("fuel"),
    name: "Тест",
    category: "invalid" as ExpenseCategory,
  });
  assert.equal(badCategory.ok, false);
  if (!badCategory.ok) assert.equal(badCategory.field, "category");

  const badAmount = validateTemplateDraft({
    ...createEmptyTemplateDraft("fuel"),
    name: "Тест",
    amountInput: "0",
  });
  assert.equal(badAmount.ok, false);
  if (!badAmount.ok) assert.equal(badAmount.field, "amount");

  const badLiters = validateTemplateDraft({
    ...createEmptyTemplateDraft("fuel"),
    name: "Тест",
    litersInput: "-5",
  });
  assert.equal(badLiters.ok, false);
  if (!badLiters.ok) assert.equal(badLiters.field, "liters");

  const longComment = validateTemplateDraft({
    ...createEmptyTemplateDraft("other"),
    name: "Тест",
    comment: "б".repeat(501),
  });
  assert.equal(longComment.ok, false);
  if (!longComment.ok) assert.equal(longComment.field, "comment");
});

test("schedule preview clamps short months and anchors quarterly and yearly payments", () => {
  const draft = { ...createEmptyTemplateDraft("parking"), recurrenceDay: "31" };
  const february = new Date(2024, 1, 20);
  assert.equal(previewTemplateDueDate({ ...draft, recurrenceKind: "monthly" }, undefined, february), "2024-02-29");
  assert.equal(previewTemplateDueDate({ ...draft, recurrenceKind: "quarterly" }, undefined, february), "2024-04-30");
  assert.equal(previewTemplateDueDate({ ...draft, recurrenceKind: "yearly", recurrenceMonth: "2" }, undefined, february), "2024-02-29");
});
