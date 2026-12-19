import assert from "node:assert/strict";
import test from "node:test";
import type { Expense } from "@shared/types";
import {
  analyzeFuelStations,
  detectFuelGrade,
  detectFuelStationBrand,
  fuelGradeLabel,
  fuelStationBrandLabel,
  parseFuelGrade,
  parseFuelStationBrand,
} from "./fuel-stations.ts";

function fuel({ id, ...overrides }: Partial<Expense> & Pick<Expense, "id">): Expense {
  return {
    id,
    date: "2026-05-01",
    category: "fuel",
    amountKopecks: 300000,
    liters: 50,
    odometerKm: null,
    isFullTank: true,
    missedPrevious: false,
    comment: "",
    source: "manual",
    attachmentCount: 0,
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
    ...overrides,
  };
}

test("detectFuelStationBrand recognizes Russian and English aliases", () => {
  const cases: [string, string][] = [
    ["Лукойл АИ-95", "lukoil"],
    ["lukoil", "lukoil"],
    ["Газпромнефть", "gazpromneft"],
    ["Газпром нефть", "gazpromneft"],
    ["ГПН 95", "gazpromneft"],
    ["gpn", "gazpromneft"],
    ["Роснефть", "rosneft"],
    ["ROSneft", "rosneft"],
    ["Татнефть", "tatneft"],
    ["tatneft", "tatneft"],
    ["Башнефть", "bashneft"],
    ["Bashneft", "bashneft"],
    ["Teboil", "shell"],
    ["Шелл", "shell"],
    ["Shell", "shell"],
    ["Трасса", "trassa"],
    ["Нефтьмагистраль", "neftmagistral"],
    ["Нефть-магистраль", "neftmagistral"],
    ["ЕКА", "eka"],
    ["EKA", "eka"],
    ["BP", "bp"],
    ["bp", "bp"],
    ["Яндекс Заправки", "yandex"],
    ["Яндекс.Заправки", "yandex"],
    ["yandex заправки", "yandex"],
    ["Газпром", "gazprom"],
    ["Опти", "opti"],
    ["Ирбис", "irbis"],
    ["ТАИФ", "taif"],
  ];
  for (const [text, expected] of cases) {
    assert.equal(detectFuelStationBrand(text), expected, text);
  }
});

test("detectFuelStationBrand respects word boundaries and longest aliases", () => {
  assert.equal(detectFuelStationBrand("Газпромнефть"), "gazpromneft");
  assert.equal(detectFuelStationBrand("Газпром"), "gazprom");
  assert.equal(detectFuelStationBrand("Оптимальный маршрут"), null);
  assert.equal(detectFuelStationBrand("Шелковый путь"), null);
  assert.equal(detectFuelStationBrand("Трассировка"), null);
  assert.equal(detectFuelStationBrand("BPM"), null);
  assert.equal(detectFuelStationBrand("Транснефть"), null);
  assert.equal(detectFuelStationBrand(""), null);
});

test("parseFuelStationBrand checks comment, then subcategory, then line items", () => {
  assert.equal(parseFuelStationBrand({ comment: "Лукойл", subcategory: "Газпромнефть" }), "lukoil");
  assert.equal(parseFuelStationBrand({
    comment: "Заправка",
    subcategory: "Татнефть",
    lineItems: [{ name: "Роснефть" }],
  }), "tatneft");
  assert.equal(parseFuelStationBrand({
    comment: "",
    subcategory: "Бензин",
    lineItems: [{ name: "Кофе" }, { name: "Ирбис" }],
  }), "irbis");
  assert.equal(parseFuelStationBrand({ comment: "АИ-95", subcategory: "топливо" }), null);
});

test("detectFuelGrade recognizes explicit octane, diesel and gas patterns", () => {
  const cases: [string, string][] = [
    ["АИ-92", "ai92"],
    ["аи 92", "ai92"],
    ["АИ92", "ai92"],
    ["AI-95", "ai95"],
    ["АИ-95+", "ai95plus"],
    ["АИ 95 +", "ai95plus"],
    ["95+", "ai95plus"],
    ["95 +", "ai95plus"],
    ["АИ-98", "ai98"],
    ["98", "ai98"],
    ["АИ-100", "ai100"],
    ["100", "ai100"],
    ["100 ЭКТО", "ai100"],
    ["95 G-Drive", "ai95"],
    ["G-Drive 95", "ai95"],
    ["ДТ", "dt"],
    ["дт-л", "dt"],
    ["дизель", "dt"],
    ["Дизельное топливо", "dt"],
    ["diesel", "dt"],
    ["газ", "gas"],
    ["LPG", "gas"],
    ["пропан", "gas"],
    ["метан", "gas"],
    ["CNG", "gas"],
  ];
  for (const [text, expected] of cases) {
    assert.equal(detectFuelGrade(text), expected, text);
  }
});

test("detectFuelGrade ignores dates, prices, volumes, odometers and brand words", () => {
  const ignored = [
    "12.05.2024",
    "2024-05-12",
    "65.95 ₽",
    "95,50",
    "95.50",
    "95 л",
    "95 литров",
    "100 500 км",
    "95000",
    "АИ-950",
    "1000 руб",
    "заправился 12 мая",
    "Газпромнефть",
    "Газпром",
    "",
  ];
  for (const text of ignored) {
    assert.equal(detectFuelGrade(text), null, text);
  }
});

test("detectFuelGrade keeps punctuation-separated octane and picks the earliest grade", () => {
  assert.equal(detectFuelGrade("Лукойл 95, 45.5 л, 65.95 ₽"), "ai95");
  assert.equal(detectFuelGrade("АИ-95, чек"), "ai95");
  assert.equal(detectFuelGrade("Газпром АИ-95"), "ai95");
  assert.equal(detectFuelGrade("95 или АИ-98"), "ai98");
  assert.equal(detectFuelGrade("цена 65.95, налил 45,5"), null);
});

test("detectFuelGrade prefers explicit markers over bare numbers and ignores №/# numbers", () => {
  assert.equal(detectFuelGrade("АЗС № 95, ДТ"), "dt");
  assert.equal(detectFuelGrade("АЗС #95, дизель"), "dt");
  assert.equal(detectFuelGrade("АЗС № 100, Газ"), "gas");
  assert.equal(detectFuelGrade("АЗС № 95"), null);
  assert.equal(detectFuelGrade("АЗС # 95"), null);
  assert.equal(detectFuelGrade("АЗС №95"), null);
  assert.equal(detectFuelGrade("АЗС 95, АИ-92"), "ai92");
});

test("parseFuelGrade checks comment, then subcategory, then line items", () => {
  assert.equal(parseFuelGrade({
    comment: "АИ-98",
    subcategory: "АИ-95",
    lineItems: [{ name: "ДТ" }],
  }), "ai98");
  assert.equal(parseFuelGrade({
    comment: "65.95 ₽",
    subcategory: "АИ-95",
    lineItems: [{ name: "ДТ" }],
  }), "ai95");
  assert.equal(parseFuelGrade({
    comment: "",
    subcategory: "Топливо",
    lineItems: [{ name: "Бензин 100 ЭКТО" }],
  }), "ai100");
  assert.equal(parseFuelGrade({ comment: "Лукойл" }), null);
});

test("label helpers return human labels", () => {
  assert.equal(fuelStationBrandLabel("lukoil"), "Лукойл");
  assert.equal(fuelStationBrandLabel("gazpromneft"), "Газпромнефть");
  assert.equal(fuelStationBrandLabel("yandex"), "Яндекс Заправки");
  assert.equal(fuelGradeLabel("ai95plus"), "АИ-95+");
  assert.equal(fuelGradeLabel("gas"), "Газ (LPG)");
});

test("analyzeFuelStations returns empty analytics for missing or non-fuel expenses", () => {
  for (const input of [undefined, null, []]) {
    const result = analyzeFuelStations(input);
    assert.equal(result.fuelExpenseCount, 0);
    assert.equal(result.overallAvgPricePerLiterKopecks, null);
    assert.deepEqual(result.byBrand, []);
    assert.deepEqual(result.byGrade, []);
  }
  const serviceOnly = analyzeFuelStations([
    fuel({ id: 1, category: "service", comment: "Лукойл АИ-95" }),
  ]);
  assert.equal(serviceOnly.fuelExpenseCount, 0);
  assert.deepEqual(serviceOnly.byBrand, []);
  assert.deepEqual(serviceOnly.byGrade, []);
});

test("analyzeFuelStations computes weighted per-brand and per-grade aggregates with deltas", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, date: "2026-05-01", comment: "Лукойл АИ-95", liters: 50, amountKopecks: 300000 }),
    fuel({ id: 2, date: "2026-05-03", comment: "Лукойл АИ-95", liters: 10, amountKopecks: 70000 }),
    fuel({ id: 3, date: "2026-05-05", comment: "Роснефть АИ-92", liters: 40, amountKopecks: 280000 }),
  ]);

  assert.equal(result.fuelExpenseCount, 3);
  // Overall weighted price: 650 000 kopecks / 100 L = 65.00 ₽/L.
  assert.equal(result.overallAvgPricePerLiterKopecks, 6500);

  assert.equal(result.byBrand.length, 2);
  const [lukoil, rosneft] = result.byBrand;
  assert.equal(lukoil!.id, "lukoil");
  assert.equal(lukoil!.label, "Лукойл");
  assert.equal(lukoil!.fillCount, 2);
  assert.equal(lukoil!.totalLiters, 60);
  assert.equal(lukoil!.totalKopecks, 370000);
  // Weighted 370 000 / 60 L = 6166.67 -> 6167 kopecks, not the 6500 simple mean.
  assert.equal(lukoil!.avgPricePerLiterKopecks, 6167);
  assert.equal(lukoil!.priceDeltaKopecks, -333);
  assert.equal(lukoil!.priceDeltaPercent, -5.1);
  assert.equal(lukoil!.avgConsumptionLPer100Km, null);

  assert.equal(rosneft!.id, "rosneft");
  assert.equal(rosneft!.fillCount, 1);
  assert.equal(rosneft!.totalLiters, 40);
  assert.equal(rosneft!.totalKopecks, 280000);
  assert.equal(rosneft!.avgPricePerLiterKopecks, 7000);
  assert.equal(rosneft!.priceDeltaKopecks, 500);
  assert.equal(rosneft!.priceDeltaPercent, 7.7);

  assert.equal(result.byGrade.length, 2);
  const [ai95, ai92] = result.byGrade;
  assert.equal(ai95!.id, "ai95");
  assert.equal(ai95!.label, "АИ-95");
  assert.equal(ai95!.fillCount, 2);
  assert.equal(ai95!.totalLiters, 60);
  assert.equal(ai95!.totalKopecks, 370000);
  assert.equal(ai95!.avgPricePerLiterKopecks, 6167);
  assert.equal(ai95!.priceDeltaKopecks, -333);
  assert.equal(ai92!.id, "ai92");
  assert.equal(ai92!.fillCount, 1);
  assert.equal(ai92!.avgPricePerLiterKopecks, 7000);
  assert.equal(ai92!.priceDeltaKopecks, 500);
});

test("analyzeFuelStations sorts by fill count, then total spend", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, comment: "Лукойл", liters: 20, amountKopecks: 100000 }),
    fuel({ id: 2, comment: "Лукойл", liters: 20, amountKopecks: 100000 }),
    fuel({ id: 3, comment: "Роснефть", liters: 20, amountKopecks: 150000 }),
    fuel({ id: 4, comment: "Роснефть", liters: 20, amountKopecks: 150000 }),
    fuel({ id: 5, comment: "Татнефть", liters: 20, amountKopecks: 900000 }),
  ]);
  assert.deepEqual(result.byBrand.map((item) => item.id), ["rosneft", "lukoil", "tatneft"]);
  assert.equal(result.byBrand[0]!.fillCount, 2);
  assert.equal(result.byBrand[0]!.totalKopecks, 300000);
  assert.equal(result.byBrand[1]!.totalKopecks, 200000);
  assert.equal(result.byBrand[2]!.fillCount, 1);
});

test("analyzeFuelStations excludes refunds and non-fuel rows from totals", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, comment: "Лукойл АИ-95", liters: 40, amountKopecks: 300000 }),
    fuel({ id: 2, comment: "Лукойл АИ-95", liters: 40, amountKopecks: 300000, isRefund: true }),
    fuel({ id: 3, comment: "Лукойл АИ-95", liters: 40, amountKopecks: 300000, refundOfExpenseId: 1 }),
  ]);
  assert.equal(result.fuelExpenseCount, 1);
  assert.equal(result.byBrand.length, 1);
  assert.equal(result.byBrand[0]!.fillCount, 1);
  assert.equal(result.byBrand[0]!.totalLiters, 40);
  assert.equal(result.byBrand[0]!.totalKopecks, 300000);
  assert.equal(result.byBrand[0]!.avgPricePerLiterKopecks, 7500);
});

test("analyzeFuelStations counts fills without liters but keeps price weighted by measured liters", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, comment: "Лукойл АИ-95", liters: 50, amountKopecks: 300000 }),
    fuel({ id: 2, comment: "Лукойл АИ-95", liters: null, amountKopecks: 100000 }),
  ]);
  const lukoil = result.byBrand[0]!;
  assert.equal(lukoil.fillCount, 2);
  assert.equal(lukoil.totalLiters, 50);
  assert.equal(lukoil.totalKopecks, 400000);
  assert.equal(lukoil.avgPricePerLiterKopecks, 6000);
  assert.equal(result.overallAvgPricePerLiterKopecks, 6000);
});

test("analyzeFuelStations computes full-tank intervals with partial fills and attributes them to the closing fill", () => {
  const result = analyzeFuelStations([
    fuel({
      id: 1, date: "2026-01-01", comment: "Лукойл АИ-95",
      liters: 50, odometerKm: 10000, amountKopecks: 300000,
    }),
    fuel({
      id: 2, date: "2026-01-10", comment: "Лукойл АИ-95",
      liters: 10, odometerKm: null, isFullTank: false, amountKopecks: 60000,
    }),
    fuel({
      id: 3, date: "2026-01-20", comment: "Роснефть АИ-92",
      liters: 35, odometerKm: 10500, amountKopecks: 220500,
    }),
    fuel({
      id: 4, date: "2026-02-01", comment: "Роснефть АИ-92",
      liters: 42, odometerKm: 11000, amountKopecks: 264600,
    }),
  ]);

  const lukoil = result.byBrand.find((item) => item.id === "lukoil")!;
  const rosneft = result.byBrand.find((item) => item.id === "rosneft")!;
  // First interval: 10 L partial + 35 L closing fill over 500 km = 9.0 L/100 km.
  // Second interval: 42 L over 500 km = 8.4 L/100 km. Both close on Роснефть АИ-92.
  assert.equal(lukoil.avgConsumptionLPer100Km, null);
  assert.equal(rosneft.avgConsumptionLPer100Km, 8.7);

  const ai95 = result.byGrade.find((item) => item.id === "ai95")!;
  const ai92 = result.byGrade.find((item) => item.id === "ai92")!;
  assert.equal(ai95.avgConsumptionLPer100Km, null);
  assert.equal(ai92.avgConsumptionLPer100Km, 8.7);
});

test("analyzeFuelStations resets on missedPrevious full tank and uses it as the next anchor", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, date: "2026-01-01", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    fuel({
      id: 2, date: "2026-01-10", comment: "Роснефть АИ-92",
      liters: 35, odometerKm: 10500, missedPrevious: true,
    }),
    fuel({ id: 3, date: "2026-01-20", comment: "Татнефть АИ-95", liters: 40, odometerKm: 11000 }),
    fuel({ id: 4, date: "2026-02-01", comment: "Татнефть АИ-95", liters: 45, odometerKm: 11500 }),
  ]);

  assert.equal(result.byBrand.find((item) => item.id === "lukoil")!.avgConsumptionLPer100Km, null);
  assert.equal(result.byBrand.find((item) => item.id === "rosneft")!.avgConsumptionLPer100Km, null);
  // Missed fill #2 breaks its incoming interval yet anchors the next one:
  // fill #3 closes 40 L / 500 km = 8.0; fill #4 closes 45 L / 500 km = 9.0.
  assert.equal(result.byBrand.find((item) => item.id === "tatneft")!.avgConsumptionLPer100Km, 8.5);
  assert.equal(result.byGrade.find((item) => item.id === "ai92")!.avgConsumptionLPer100Km, null);
});

test("analyzeFuelStations skips month-precision fills as dated consumption anchors", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, date: "2026-01-01", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    fuel({
      id: 2, date: "2026-01-15", comment: "Роснефть АИ-92",
      liters: 40, odometerKm: 10400, datePrecision: "month",
    }),
    fuel({ id: 3, date: "2026-01-20", comment: "Роснефть АИ-92", liters: 40, odometerKm: 11000 }),
    fuel({ id: 4, date: "2026-02-01", comment: "Роснефть АИ-92", liters: 40, odometerKm: 11500 }),
  ]);

  assert.equal(result.byBrand.find((item) => item.id === "lukoil")!.avgConsumptionLPer100Km, null);
  // Fill #2 is skipped; fill #3 becomes the anchor and fill #4 closes 40 L / 500 km = 8.0.
  assert.equal(result.byBrand.find((item) => item.id === "rosneft")!.avgConsumptionLPer100Km, 8);
  assert.equal(result.byGrade.find((item) => item.id === "ai95")!.avgConsumptionLPer100Km, null);
});

test("analyzeFuelStations treats unknown tank status as ambiguous and breaks the interval", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, date: "2026-01-01", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    fuel({
      id: 2, date: "2026-01-10", comment: "Роснефть АИ-92",
      liters: 40, odometerKm: 10500, tankStatus: "unknown",
    }),
    fuel({ id: 3, date: "2026-01-20", comment: "Татнефть АИ-95", liters: 40, odometerKm: 11000 }),
    fuel({ id: 4, date: "2026-02-01", comment: "Татнефть АИ-95", liters: 40, odometerKm: 11500 }),
  ]);

  assert.equal(result.byBrand.find((item) => item.id === "lukoil")!.avgConsumptionLPer100Km, null);
  assert.equal(result.byBrand.find((item) => item.id === "rosneft")!.avgConsumptionLPer100Km, null);
  assert.equal(result.byBrand.find((item) => item.id === "tatneft")!.avgConsumptionLPer100Km, 8);
});

test("analyzeFuelStations requires odometer and liters on interval endpoints and a positive distance", () => {
  const result = analyzeFuelStations([
    // Missing odometer on the anchor cannot start an interval.
    fuel({ id: 1, date: "2026-01-01", comment: "Лукойл АИ-95", liters: 40, odometerKm: null }),
    fuel({ id: 2, date: "2026-01-10", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    // Same odometer does not produce a consumption point.
    fuel({ id: 3, date: "2026-01-20", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    // Missing liters breaks the incoming interval; the full tank still anchors the next.
    fuel({ id: 4, date: "2026-02-01", comment: "Роснефть АИ-92", liters: null, odometerKm: 10500 }),
    fuel({ id: 5, date: "2026-02-10", comment: "Роснефть АИ-92", liters: 40, odometerKm: 11000 }),
    fuel({ id: 6, date: "2026-02-20", comment: "Роснефть АИ-92", liters: 40, odometerKm: 11500 }),
  ]);

  // Lukoil's only clean pair is fill #2 -> #3 at the same odometer, so no value.
  assert.equal(result.byBrand.find((item) => item.id === "lukoil")!.avgConsumptionLPer100Km, null);
  // Rosneft's only valid interval is fill #5 -> #6: 40 L / 500 km = 8.0.
  assert.equal(result.byBrand.find((item) => item.id === "rosneft")!.avgConsumptionLPer100Km, 8);
});

test("analyzeFuelStations resets the interval when a partial fill is marked missedPrevious", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, date: "2026-01-01", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    fuel({
      id: 2, date: "2026-01-05", comment: "Лукойл АИ-95",
      liters: 10, isFullTank: false, missedPrevious: true,
    }),
    fuel({ id: 3, date: "2026-01-10", comment: "Роснефть АИ-92", liters: 35, odometerKm: 10500 }),
    fuel({ id: 4, date: "2026-01-20", comment: "Роснефть АИ-92", liters: 40, odometerKm: 11000 }),
  ]);

  assert.equal(result.byBrand.find((item) => item.id === "lukoil")!.avgConsumptionLPer100Km, null);
  assert.equal(result.byBrand.find((item) => item.id === "rosneft")!.avgConsumptionLPer100Km, 8);
});

test("analyzeFuelStations rounds interval consumption and the group average to one decimal", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, date: "2026-01-01", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10000 }),
    // 25 L / 300 km = 8.333... -> 8.3
    fuel({ id: 2, date: "2026-01-10", comment: "Лукойл АИ-95", liters: 25, odometerKm: 10300 }),
    // 40 L / 500 km = 8.0
    fuel({ id: 3, date: "2026-01-20", comment: "Лукойл АИ-95", liters: 40, odometerKm: 10800 }),
  ]);

  // (8.3 + 8.0) / 2 = 8.15 -> 8.2
  assert.equal(result.byBrand[0]!.avgConsumptionLPer100Km, 8.2);
});

test("analyzeFuelStations uses the overall weighted average including fills without a recognized brand or grade", () => {
  const result = analyzeFuelStations([
    fuel({ id: 1, comment: "Лукойл АИ-95", liters: 50, amountKopecks: 300000 }),
    fuel({ id: 2, comment: "Просто заправка", liters: 50, amountKopecks: 400000 }),
  ]);

  // Overall: 700 000 / 100 L = 70.00 ₽/L; Лукойл is 60.00 ₽/L, so −10.00 ₽/L.
  assert.equal(result.overallAvgPricePerLiterKopecks, 7000);
  assert.equal(result.byBrand.length, 1);
  assert.equal(result.byBrand[0]!.avgPricePerLiterKopecks, 6000);
  assert.equal(result.byBrand[0]!.priceDeltaKopecks, -1000);
  assert.equal(result.byBrand[0]!.priceDeltaPercent, -14.3);
  assert.equal(result.byGrade.length, 1);
  assert.equal(result.byGrade[0]!.priceDeltaKopecks, -1000);
});
