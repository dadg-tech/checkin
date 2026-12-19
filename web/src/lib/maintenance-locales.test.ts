import assert from "node:assert/strict";
import test from "node:test";
import { compileRadarPacks } from "../../../scripts/radar-compiler.mjs";
import { matchOperation, operations } from "./operations.ts";
import { estimatePartWear } from "./part-wear.ts";
import operationLabels from "./locales/operations.en.json" with { type: "json" };
import radar from "./locales/radar.en.json" with { type: "json" };

test("English operation names retain catalog IDs and price qualifiers", () => {
  assert.deepEqual(Object.keys(operationLabels).sort(), operations.map(op => op.code).sort());
  for (const [code, { title }] of Object.entries(operationLabels)) {
    assert.equal(matchOperation(title)?.code, code);
    assert.deepEqual(matchOperation(title + " with materials"), { code, withMaterials: true });
    assert.deepEqual(matchOperation(title + " labor only"), { code, withMaterials: false });
  }
});

test("every compiled radar card has English text, including BMW and universal packs", () => {
  const ids = [];
  const labels: Record<string, string> = radar.labels;
  const cards: Record<string, { title: string; check: string }> = radar.cards;
  for (const { pack } of compileRadarPacks().packs.values()) {
    for (const card of pack.cards) {
      ids.push(card.id);
      const entry = cards[card.id];
      assert.ok(entry?.title && entry.check, card.id);
      assert.doesNotMatch(entry.title + entry.check, /[а-яё]/i);
      assert.doesNotMatch(labels[card.system] ?? card.system, /[а-яё]/i);
    }
    for (const aggregate of pack.aggregates) {
      assert.doesNotMatch(labels[aggregate.label] ?? aggregate.label, /[а-яё]/i);
    }
  }
  assert.deepEqual(ids.sort(), Object.keys(cards).sort());
});

test("English part names use the correct wear guide and exclude accessories", () => {
  const today = "2026-01-01";
  const wear = (name: string) => estimatePartWear({ name, doneDate: today }, 0, today);
  assert.equal(wear("Front brake pads").expectedKm, 35_000);
  assert.equal(wear("Rear brake pads").expectedKm, 45_000);
  assert.equal(wear("Cabin air filter").expectedMonths, 12);
  assert.equal(wear("Brake fluid").expectedMonths, 24);
  assert.equal(wear("Coolant hose").status, "unknown");
  assert.equal(wear("Oil filter housing").status, "unknown");
});
