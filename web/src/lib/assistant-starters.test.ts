import assert from "node:assert/strict";
import test from "node:test";
import { buildAssistantStarters } from "./assistant-starters.ts";

const today = "2026-12-12";

test("assistant starters fall back to four clean prompts without records", () => {
  const starters = buildAssistantStarters({ today });
  assert.deepEqual(starters.map(item => item.id), ["maintenance", "monthly", "mileage", "yearly"]);
  assert.deepEqual(starters.map(item => item.icon), ["wrench", "chart", "gauge", "receipt"]);
  assert.ok(starters.every(item => item.label && item.prompt));
});

test("assistant starters prioritize overdue tasks, expiring coverage and saved estimates", () => {
  const starters = buildAssistantStarters({
    today,
    currency: "RUB",
    tasks: [
      { id: 1, title: "Замена масла", kind: "service", status: "overdue", dueDate: "2026-11-01" },
      { id: 2, title: "Колодки", kind: "service", status: "due_soon", dueDate: "2026-12-20" },
      { id: 3, title: "ОСАГО", kind: "document", status: "ok", dueDate: "2027-01-20" },
    ],
    warranties: [
      { id: "w-ok", title: "Далёкая", expired: false, dueSoon: false, endDate: "2028-01-01" },
      { id: "w-soon", title: "Рейка", expired: false, dueSoon: true, endDate: "2027-01-10" },
    ],
    estimates: [
      { id: 7, text: "Замена колодок\nКолодки передние 4 500 ₽\nРабота 1 500 ₽", createdAt: "2026-12-10T10:00:00Z" },
    ],
    summary: { entryCount: 3, totalKopecks: 123_400 },
    mileage: { odometerKm: 84_312, updatedAt: "2026-12-10" },
  });
  assert.deepEqual(starters.map(item => item.id), ["task:1", "warranty:w-soon", "document:task:3", "estimate:7"]);
  assert.match(starters[0]!.prompt, /просроч/i);
  assert.match(starters[0]!.prompt, /Замена масла/);
  assert.match(starters[1]!.prompt, /гаранти/i);
  assert.match(starters[1]!.prompt, /Рейка/);
  assert.match(starters[2]!.prompt, /ОСАГО/);
  assert.match(starters[3]!.label, /Замена колодок/);
  assert.match(starters[3]!.prompt, /4 500/);
  assert.match(starters[3]!.prompt, /Работа/);
});

test("assistant starters use live spending and mileage before filling fallbacks", () => {
  const starters = buildAssistantStarters({
    today,
    currency: "RUB",
    summary: { entryCount: 2, totalKopecks: 123_400 },
    mileage: { odometerKm: 84_312, updatedAt: "2026-12-10" },
  });
  assert.deepEqual(starters.map(item => item.id), ["monthly", "mileage", "maintenance", "yearly"]);
  assert.match(starters[0]!.label, /1[\s\u00a0]234/);
  assert.match(starters[0]!.label, /за декабрь\?$/);
  assert.equal(starters[0]!.prompt, starters[0]!.label);
  assert.equal(starters[1]!.prompt, "Какой пробег?");
});

test("contextual service and monthly questions replace their generic fallbacks", () => {
  const starters = buildAssistantStarters({
    today,
    tasks: [{ id: 6, title: "Замена масла", kind: "service", status: "due_soon", dueDate: "2026-12-16" }],
    summary: { entryCount: 2, totalKopecks: 123_400 },
    mileage: { odometerKm: 84_312, updatedAt: "2026-12-10" },
  });
  assert.deepEqual(starters.map(item => item.id), ["task:6", "monthly", "mileage", "yearly"]);
  assert.match(starters[0]!.label, /Замена масла/);
  assert.match(starters[1]!.label, /1\s234/);
});

test("assistant starters ignore empty mileage and non-expiring warranties", () => {
  const starters = buildAssistantStarters({
    today,
    tasks: [{ id: 4, title: "Проверить отопитель", kind: "service", status: "ok", dueDate: "2027-03-01" }],
    warranties: [{ id: "w", title: "Далёкая", expired: false, dueSoon: false, endDate: "2028-06-01" }],
    mileage: { odometerKm: 0, updatedAt: null },
  });
  assert.deepEqual(starters.map(item => item.id), ["task:4", "monthly", "mileage", "yearly"]);
  assert.match(starters[0]!.label, /Проверить отопитель/);
  assert.equal(starters[0]!.label, starters[0]!.prompt);
  assert.match(starters[0]!.prompt, /Когда следующее ТО/);
});
