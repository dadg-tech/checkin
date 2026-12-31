import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateTransportTax,
  findTransportTaxRegion,
  nextTaxDeadlineDate,
  parseHorsepower,
  parseManualHorsepower,
  taxYearForDeadline,
  transportTaxRegions,
} from "./transport-tax.ts";

test("manual horsepower validates the whole entry without changing its magnitude", () => {
  for (const raw of ["98,5", "98.5", "-98", "98 hp", "1e2", "14999", "29", "1501", ""]) {
    assert.equal(parseManualHorsepower(raw), null);
  }
  for (const hp of [30, 98, 1500]) assert.equal(parseManualHorsepower(String(hp)), hp);
});

test("horsepower parses common engine spec markers and stays inside safe bounds", () => {
  assert.equal(parseHorsepower("B48 2.0 184 л.с."), 184);
  assert.equal(parseHorsepower("249 hp"), 249);
  assert.equal(parseHorsepower("3.0d 249лс"), 249);
  assert.equal(parseHorsepower("xDrive 3.0d 249 л. с."), 249);
  assert.equal(parseHorsepower("184,0 л.с."), 184);
  assert.equal(parseHorsepower("2.0 184"), null);
  assert.equal(parseHorsepower("B58hp"), null);
  assert.equal(parseHorsepower("29 л.с."), null);
  assert.equal(parseHorsepower("1501 hp"), null);
  assert.equal(parseHorsepower(""), null);
  assert.equal(parseHorsepower(null), null);
});

test("tax uses regional brackets and integer kopecks", () => {
  const moscow = calculateTransportTax({ horsepower: 184, cityCode: "moscow", today: "2026-06-01" });
  assert.deepEqual(moscow, {
    horsepower: 184,
    cityCode: "moscow",
    regionLabel: "Москва",
    taxYear: 2025,
    ratePerHpRub: 50,
    annualTaxKopecks: 920_000,
    monthlyTaxKopecks: 76_667,
    nextDeadlineDate: "2026-12-01",
  });

  const spb = calculateTransportTax({ horsepower: 249, cityCode: "saint-petersburg", today: "2026-06-01" });
  assert.equal(spb?.ratePerHpRub, 75);
  assert.equal(spb?.annualTaxKopecks, 1_867_500);
  assert.equal(spb?.monthlyTaxKopecks, 155_625);

  const kazan = calculateTransportTax({ horsepower: 249, cityCode: "kazan", today: "2026-06-01" });
  assert.equal(kazan?.regionLabel, "Казань");
  assert.equal(kazan?.annualTaxKopecks, 1_867_500);
});

test("Moscow uses yearly schedules with finer horsepower tiers", () => {
  const rate2025 = (horsepower: number) =>
    calculateTransportTax({ horsepower, cityCode: "moscow", today: "2026-06-01" })?.ratePerHpRub;
  assert.equal(rate2025(100), 13);
  assert.equal(rate2025(101), 28);
  assert.equal(rate2025(125), 28);
  assert.equal(rate2025(126), 35);
  assert.equal(rate2025(150), 35);
  assert.equal(rate2025(151), 45);
  assert.equal(rate2025(175), 45);
  assert.equal(rate2025(176), 50);
  assert.equal(rate2025(200), 50);
  assert.equal(rate2025(201), 65);
  assert.equal(rate2025(225), 65);
  assert.equal(rate2025(226), 75);
  assert.equal(rate2025(250), 75);
  assert.equal(rate2025(251), 150);

  const rate2026 = (horsepower: number) =>
    calculateTransportTax({ horsepower, cityCode: "moscow", today: "2027-01-01" })?.ratePerHpRub;
  assert.equal(rate2026(100), 14);
  assert.equal(rate2026(125), 31);
  assert.equal(rate2026(126), 35);
  assert.equal(rate2026(250), 75);
  assert.equal(rate2026(251), 150);

  const year2026 = calculateTransportTax({ horsepower: 100, cityCode: "moscow", today: "2027-01-01" });
  assert.equal(year2026?.taxYear, 2026);
  assert.equal(year2026?.nextDeadlineDate, "2027-12-01");
  assert.equal(year2026?.annualTaxKopecks, 140_000);
});

test("tax year follows the December 1 deadline, not the payment year", () => {
  assert.equal(taxYearForDeadline("2026-12-01"), 2025);
  assert.equal(taxYearForDeadline("2027-12-01"), 2026);
  assert.equal(
    calculateTransportTax({ horsepower: 100, cityCode: "moscow", today: "2026-06-01" })?.taxYear,
    2025,
  );
  assert.equal(
    calculateTransportTax({ horsepower: 100, cityCode: "moscow", today: "2026-12-02" })?.taxYear,
    2026,
  );
});

test("bracket boundaries and unknown city fallback are stable", () => {
  const fallback = calculateTransportTax({ horsepower: 100, cityCode: "unknown-city", today: "2026-01-15" });
  assert.equal(fallback?.cityCode, "rf");
  assert.equal(fallback?.regionLabel, "Россия");
  assert.equal(fallback?.ratePerHpRub, 2.5);
  assert.equal(fallback?.annualTaxKopecks, 25_000);

  assert.equal(findTransportTaxRegion("spb").code, "saint-petersburg");
  assert.equal(findTransportTaxRegion(undefined).code, "rf");
  assert.equal(transportTaxRegions.length, 21);
  assert.equal(new Set(transportTaxRegions.map(region => region.code)).size, transportTaxRegions.length);
  const moscow = findTransportTaxRegion("msk");
  assert.ok(moscow.schedules[2025]?.length === 8);
  assert.ok(moscow.schedules[2026]?.length === 8);
});

test("tax rejects out-of-range horsepower and finds the upcoming December 1", () => {
  assert.equal(calculateTransportTax({ horsepower: 29 }), null);
  assert.equal(calculateTransportTax({ horsepower: 1501 }), null);
  assert.equal(calculateTransportTax({ horsepower: Number.NaN }), null);

  assert.equal(nextTaxDeadlineDate("2026-11-30"), "2026-12-01");
  assert.equal(nextTaxDeadlineDate("2026-12-01"), "2026-12-01");
  assert.equal(nextTaxDeadlineDate("2026-12-02"), "2027-12-01");
  assert.equal(nextTaxDeadlineDate("2027-01-01"), "2027-12-01");
});
