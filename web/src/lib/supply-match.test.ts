import assert from "node:assert/strict";
import { test } from "node:test";
import type { Supply } from "@shared/types";
import { buildPlanCandidateFromSupply, inferZoneFromWork, matchSuppliesForWork, missingConsumablesForWork, supplyNameWithSku, supplyPart } from "./supply-match.ts";

function lot(name: string, quantity = 1): Supply {
  return { id: 1, name, quantity, unit: "pcs", location: "garage", purchaseDate: "2026-12-01", expenseId: null };
}

test("matches oil and the requested filter subtype, excluding exhausted stock", () => {
  const stock = [lot("Motor oil 5W-30"), lot("Масляный фильтр Mann"), lot("Фильтр воздушный"), lot("Oil filter", 0)];
  assert.deepEqual(matchSuppliesForWork("Замена масла и масляного фильтра", stock), stock.slice(0, 2));
  assert.deepEqual(matchSuppliesForWork("Нужен фильтр", stock), stock.slice(1, 3));
});

test("handles normalized words and non-consumable token overlap", () => {
  const stock = [lot("Щётки Bosch"), lot("Герметик")];
  assert.deepEqual(matchSuppliesForWork("Замена дворников", stock), stock.slice(0, 1));
  assert.deepEqual(matchSuppliesForWork("Нужен герметик", stock), stock.slice(1));
});

test("infers zones and creates a candidate with an actual SKU or a placeholder", () => {
  assert.equal(inferZoneFromWork("Передние колодки"), "brakes");
  assert.equal(inferZoneFromWork("Сменить ATF"), "transmission");
  assert.equal(inferZoneFromWork("Диагностика", "rear"), "rear");
  assert.deepEqual(buildPlanCandidateFromSupply("  Фильтр W712-95  ", "engine"), {
    zone: "engine", name: "Фильтр W712-95", sku: "W712-95", manufacturer: "",
  });
  assert.equal(buildPlanCandidateFromSupply("Масло 5W-30 1000ml", "engine").sku, "Уточнить артикул");
  assert.deepEqual(buildPlanCandidateFromSupply("Фильтр SKU: 00-47 / B", "engine"), {
    zone: "engine", name: "Фильтр", sku: "00-47 / B", manufacturer: "",
  });
  assert.equal(buildPlanCandidateFromSupply("а".repeat(140), "engine").name.length, 120);
});

test("supply names round-trip a cart SKU without duplicating or truncating it", () => {
  const name = supplyNameWithSku("Фильтр SKU: old", "00-47 / B");
  assert.ok(name);
  assert.deepEqual(supplyPart(name), { name: "Фильтр", sku: "00-47 / B" });
  assert.equal(supplyNameWithSku("Масло", ""), "Масло");
  assert.equal(supplyNameWithSku("A".repeat(110), "0042")?.length, 120);
  assert.equal(supplyNameWithSku("A".repeat(111), "0042"), null);
});

test("reports each missing consumable even when another one is in stock", () => {
  const stock = [lot("Масло 5W-30"), lot("Масляный фильтр Mann", 0)];
  assert.deepEqual(missingConsumablesForWork("Замена масла и фильтра", stock), [
    { type: "filter", name: "Фильтр" },
  ]);
  assert.deepEqual(missingConsumablesForWork("Замена масла и воздушного фильтра", [lot("Масляный фильтр")]), [
    { type: "air-filter", name: "Воздушный фильтр" },
    { type: "oil", name: "Моторное масло" },
  ]);
});
