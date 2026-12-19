import assert from "node:assert/strict";
import test from "node:test";
import { marketChange, marketPlot, suggestMarketSelection } from "./market.ts";

test("suggests only an exact model and a single year from this car", () => {
  const models = [
    { id: "kia/rio", make: "Kia", name: "Rio" },
    { id: "kia/rio-x-line", make: "Kia", name: "Rio X-Line" },
    { id: "vaz/vesta", make: "ВАЗ (Лада)", name: "Vesta" },
  ];
  assert.deepEqual(suggestMarketSelection({ name: "KIA Rio X-Line", spec: "2018 · 1.6" }, models),
    { make: "Kia", modelId: "kia/rio-x-line", year: "2018" });
  assert.deepEqual(suggestMarketSelection({ name: "Lada Vesta 2020", spec: "" }, models),
    { make: "ВАЗ (Лада)", modelId: "vaz/vesta", year: "2020" });
  assert.deepEqual(suggestMarketSelection({ name: "Рыжик", spec: "Kia Rio 2018" }, models),
    { make: "Kia", modelId: "kia/rio", year: "2018" });
  assert.deepEqual(suggestMarketSelection({ name: "Рыжик", spec: "2018 / 2019" }, models),
    { make: "", modelId: "", year: "" });
});

test("shows signed change relative to the starting price, rounded to a tenth", () => {
  assert.equal(marketChange(100_000_000, 104_250_000), "+42 500 ₽ · +4,3%");
  assert.equal(marketChange(200_000_000, 175_000_000), "−250 000 ₽ · −12,5%");
  assert.equal(marketChange(100_000_000, 100_000_100), "+1 ₽ · менее 0,1%");
  assert.equal(marketChange(100_000_000, 100_000_000), "Без изменений");
});

test("plots December and January together and leaves missing months blank", () => {
  const { plot } = marketPlot(["2025-12", "2026-01", "2026-03"].map((month) => ({
    month, priceKopecks: 100_000_000, listingCount: 16,
  })));
  assert.deepEqual(plot.map((point) => point.connected), [false, true, false]);
  assert.ok(plot[2]!.x - plot[1]!.x > plot[1]!.x - plot[0]!.x);
  assert.ok(plot.every((point) => Number.isFinite(point.y) && point.y === plot[0]!.y));
});
