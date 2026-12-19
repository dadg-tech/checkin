import assert from "node:assert/strict";
import test from "node:test";
import { inspectionPresets, inspectionTemplateSchema } from "./inspections.ts";

test("inspection editor preserves the order and wording of presets and ignores blank lines", () => {
  for (const preset of inspectionPresets) {
    const form = { name: ` ${preset.name} `, items: `\n ${preset.items.join(" \r\n\r\n ")} \n` };
    assert.deepEqual(inspectionTemplateSchema.parse(form), preset);
  }
});

test("inspection editor rejects ambiguous or incomplete templates and enforces character and item limits", () => {
  const items = Array.from({ length: 50 }, (_, i) => `Пункт ${i}`).join("\n");
  const valid = (name: string, items: string) => inspectionTemplateSchema.safeParse({ name, items }).success;
  assert.equal(valid(" ", items), false);
  assert.equal(valid("а".repeat(61), items), false);
  assert.equal(valid("ТО", "\n  \n"), false);
  assert.equal(valid("ТО", "Задние колодки \n задние КОЛОДКИ"), false);
  assert.equal(valid("ТО", "а".repeat(121)), false);
  assert.equal(valid("ТО", items + "\nПодвеска"), false);
  assert.equal(valid("🚗".repeat(60), "а".repeat(120)), true);
  assert.equal(valid("ТО", items), true);
});
