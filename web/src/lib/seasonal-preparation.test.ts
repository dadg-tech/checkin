import assert from "node:assert/strict";
import test from "node:test";
import type { TireSet, TiresResponse } from "@shared/types";
import { inspectionTemplateSchema } from "./inspections.ts";
import { currentSeason, seasonalPresets, seasons, tirePreparation } from "./seasonal-preparation.ts";

test("seasonal checks use local calendar months and fit the inspection editor", () => {
  const months = Array.from({ length: 12 }, (_, i) => currentSeason(new Date(2026, i, 1)));
  assert.deepEqual(months, [
    "Зима", "Зима", "Весна", "Весна", "Весна", "Лето",
    "Лето", "Лето", "Осень", "Осень", "Осень", "Зима",
  ]);
  assert.equal(new Set(seasons.map((s) => seasonalPresets[s].name)).size, 4);
  for (const season of seasons) {
    const preset = seasonalPresets[season];
    assert.deepEqual(inspectionTemplateSchema.parse({ name: preset.name, items: preset.items.join("\n") }), preset);
  }
});

const winter: TireSet = {
  season: "winter", purchaseDate: null, model: "Winter", size: "", storageLocation: "Стеллаж", lifespanKm: 5000,
};
const summer: TireSet = { ...winter, season: "summer", model: "Summer" };
const tires: TiresResponse = {
  sets: [winter, summer],
  changeovers: [{ id: 2, season: "winter", date: "2025-11-07", odometerKm: 9_000 }],
};
const car = { odometerKm: 14_000, odometerUpdatedAt: "2026-02-05" };

test("preparation distinguishes active and stored sets and reports the recorded lifespan", () => {
  const cold = tirePreparation("Зима", tires, car);
  assert.match(cold, /Winter.*на машине.*5.000.*достигнут указанный ресурс/);
  assert.doesNotMatch(cold, /Стеллаж/);
  assert.equal(tirePreparation("Осень", tires, car), cold);
  const warm = tirePreparation("Лето", tires, car);
  assert.match(warm, /Summer.*Стеллаж/);
  assert.doesNotMatch(warm, /пробег|на машине/);
  assert.equal(tirePreparation("Весна", tires, car), warm);
});

test("unknown changeover history or a replaced set never implies installation", () => {
  const fresh = { ...winter, purchaseDate: "2026-01-02" };
  for (const data of [{ ...tires, changeovers: [] }, { ...tires, sets: [fresh] }]) {
    assert.doesNotMatch(tirePreparation("Зима", data, car), /пробег|на машине|ресурс/);
  }
});
