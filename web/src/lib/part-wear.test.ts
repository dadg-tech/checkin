import assert from "node:assert/strict";
import test from "node:test";
import type { InstalledPart } from "@shared/types";
import { estimatePartWear, summarizePartWear } from "./part-wear.ts";
import { partHistories } from "./parts.ts";

const today = "2026-08-19";

test("recognizes normalized guide names and uses the installation axle for pads", () => {
  const cases = [
    ["передние тормозные колодки", 35_000, undefined],
    ["задние колодки", 45_000, undefined],
    ["Тормозные диски задние", 75_000, undefined],
    ["свечи зажигания", 45_000, undefined],
    ["воздушный фильтр", 15_000, 12],
    ["фильтр салона (угольный)", 15_000, 12],
    ["масляный фильтр", 10_000, 12],
    ["топливный фильтр", 40_000, undefined],
    ["АКБ", undefined, 48],
    ["передний амортизатор", 80_000, undefined],
    ["комплект ремня ГРМ", 90_000, 60],
    ["Ремень приводной", 60_000, undefined],
    ["ЩЁТКИ-СТЕКЛООЧИСТИТЕЛЯ", undefined, 12],
    ["Тормозная жидкость DOT 4", undefined, 24],
    ["Антифриз", 60_000, 48],
  ] as const;

  for (const [name, expectedKm, expectedMonths] of cases) {
    const wear = estimatePartWear({ name, doneDate: today }, 0, today);
    assert.equal(wear.expectedKm, expectedKm, name);
    assert.equal(wear.expectedMonths, expectedMonths, name);
    assert.equal(wear.status, "ok", name);
  }
  const rear = estimatePartWear({ name: "Колодки", axle: "rear", doneDate: today }, 0, today);
  assert.equal(rear.expectedKm, 45_000);
  assert.equal(estimatePartWear({ name: "Колодки спереди", doneDate: today }, 35_000, today).status, "overdue");
  assert.equal(estimatePartWear({ name: "Колодки сзади", doneDate: today }, 36_000, today).status, "approaching");
  assert.match(estimatePartWear({ name: "Колодки спереди", doneDate: today }, 1_750, today).summary, /^Использовано ~5% ресурса$/);
  for (const name of [
    "Колодки", "Колодки ручника задние", "Датчик износа передних колодок",
    "Свечи накаливания", "Амортизатор капота", "Клемма АКБ", "Суппорт",
    "Кожух ремня ГРМ", "Крышка бачка тормозной жидкости", "Бачок охлаждающей жидкости",
  ]) {
    const wear = estimatePartWear({ name, doneDate: today }, 30_000, today);
    assert.equal(wear.status, "unknown", name);
    assert.equal(wear.elapsedKm, 30_000, name);
  }
});

test("uses the greater share of mileage and calendar age, with exact status thresholds", () => {
  const filter = { name: "Масляный фильтр", doneDate: "2025-11-19" };
  assert.equal(estimatePartWear(filter, 7_900, today).status, "ok");
  assert.equal(estimatePartWear(filter, 7_999, today).wearPercent, 79);
  assert.equal(estimatePartWear(filter, 8_000, today).status, "approaching");
  assert.equal(estimatePartWear(filter, 10_000, today).status, "overdue");
  assert.equal(estimatePartWear(filter, 12_000, today).wearPercent, 120);
  const anniversary = estimatePartWear({ ...filter, doneDate: "2024-02-29" }, null, "2025-02-28");
  assert.equal(anniversary.wearPercent, 100);
  assert.equal(anniversary.ageLabel, "1 г.");
  assert.equal(estimatePartWear({ ...filter, doneDate: "2025-07-19" }, 500, today).wearPercent, 108);
  assert.equal(estimatePartWear({ ...filter, doneDate: "2025-09-19" }, null, today).status, "approaching");
});

test("formats age and handles missing, invalid and future measurements", () => {
  const name = "АКБ";
  for (const [doneDate, ageLabel] of [
    ["2024-05-19", "2 г. 3 мес."], ["2026-01-19", "7 мес."],
    ["2026-08-01", "18 дн."], [today, "сегодня"],
  ] as const) {
    assert.equal(estimatePartWear({ name, doneDate }, null, today).ageLabel, ageLabel);
  }

  for (const doneDate of ["", "2026-02-30", "2026-08-20"]) {
    const wear = estimatePartWear({ name, doneDate }, 50_000, today);
    assert.equal(wear.ageDays, null);
    assert.equal(wear.status, "unknown");
  }
  const plugs = estimatePartWear({ name: "Свечи зажигания", doneDate: "2020-01-01" }, null, today);
  assert.equal(plugs.wearPercent, null);
  assert.equal(plugs.status, "unknown");
  assert.equal(estimatePartWear({ name: "Свечи", doneDate: "" }, 36_000, today).status, "approaching");
  assert.equal(estimatePartWear({ name, doneDate: "2026-08-01" }, null, today).ageDays, 18);
});

test("summarizes only current installations and honors odometer freshness", () => {
  const base: InstalledPart = {
    zone: "engine", name: "Воздушный фильтр", id: "filter", sku: "sku", purchaseUrl: "",
    serviceLogId: 2, amountKopecks: null, expenseId: null, doneDate: "2026-02-19", odometerKm: 15_000,
  };
  const parts: InstalledPart[] = [
    base,
    { ...base, id: "old", serviceLogId: 1, doneDate: "2022-01-01", odometerKm: 0 },
    { ...base, name: "Антифриз", id: "coolant", doneDate: "2021-08-19", odometerKm: 20_000 },
    { ...base, name: "Свечи зажигания", id: "plugs", odometerKm: null },
  ];
  const histories = partHistories(parts, 27_000, today);
  assert.equal(histories.find(row => row.current.id === base.id)?.distanceKm, 12_000);
  assert.deepEqual(summarizePartWear(histories, today),
    { total: 3, attentionCount: 2, overdueCount: 1, approachingCount: 1 });
  assert.deepEqual(summarizePartWear(partHistories(parts, 27_000, "2026-01-01"), today),
    { total: 3, attentionCount: 1, overdueCount: 1, approachingCount: 0 });
});
