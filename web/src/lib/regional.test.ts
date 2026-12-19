import test from "node:test";
import assert from "node:assert/strict";
import { consumptionValue, fromMetric, readingFormat, readRegional, regionalLocale, toMetric } from "./regional.ts";
import { computeFuelAmountKopecks, computePricePerLiterKopecks } from "./money.ts";
import { tripBudget } from "./trip-budget.ts";

test("regional defaults survive blocked storage, malformed data and unknown options", () => {
  const defaults = { region: "auto", distance: "km", volume: "l", economy: "l100" };
  for (const raw of [null, "{!", "null", '{"region":"bad","volume":"gal"}']) {
    assert.deepEqual(readRegional(() => raw), defaults);
  }
  assert.deepEqual(readRegional(() => { throw Error(); }), defaults);
  assert.equal(regionalLocale("ru", "auto"), "ru-RU");
  assert.equal(regionalLocale("en", "auto"), "en-GB");
  assert.equal(regionalLocale("en", "de-DE"), "de-DE");
});

test("different gallons and inverse economy units use the correct physical conversion", () => {
  assert.equal(toMetric("1", "us"), "3.785");
  assert.equal(toMetric("1,0", "uk"), "4.546");
  assert.equal(toMetric("100", "mi"), "161");
  assert.equal(toMetric("", "mi"), "");
  assert.equal(toMetric("1e3", "mi"), "invalid");
  assert.equal(consumptionValue(10, "mpg-us")?.toFixed(2), "23.52");
  assert.equal(consumptionValue(10, "mpg-uk")?.toFixed(2), "28.25");
  assert.equal(consumptionValue(8, "km-l"), 12.5);
  assert.equal(consumptionValue(0, "mpg-us"), null);
});

test("editing a converted reading retains every canonical km and ml", () => {
  for (const n of [1, 17, 244, 999, 123456, 9999999]) {
    for (const unit of ["mi", "us", "uk"] as const) {
      const raw = String(unit === "mi" ? n : n / 1000);
      assert.equal(toMetric(fromMetric(raw, unit), unit), raw);
    }
  }
});


test("pump prices use original gallons and ignore stale quantities", () => {
  for (const unit of ["us", "uk"] as const) {
    const liters = toMetric("10.5", unit);
    assert.equal(computeFuelAmountKopecks("120", liters, { unit, quantity: 10.5 }), 126000);
    assert.equal(computePricePerLiterKopecks(126000, liters, { unit, quantity: 10.5 }), 12000);
    assert.equal(computeFuelAmountKopecks("3.50", liters, { unit, quantity: 42 }), 3675);
  }
});

test("trip budget accepts mixed regional units and rounds the final price only", () => {
  const input = { distance: "300", consumption: "30", price: "3.99", people: "2", extras: "" };
  for (const unit of ["us", "uk"] as const) {
    const result = tripBudget(input, { distance: "mi", volume: unit, economy: unit === "us" ? "mpg-us" : "mpg-uk" });
    assert.equal(result?.totalKopecks, 3990);
    assert.equal(result?.shareKopecks, 1995);
    assert.equal(result?.liters?.toFixed(3), unit === "us" ? "37.854" : "45.461");
  }
  assert.equal(tripBudget(input, { distance: "mi", volume: "l", economy: "km-l" })?.totalKopecks, 6421);
  assert.equal(tripBudget(input, { distance: "km", volume: "us", economy: "l100" })?.totalKopecks, 9486);
});

test("distance and volume use the selected region's decimal and grouping rules at input only", () => {
  for (const [locale, grouped, fractional, combined] of [
    ["en-US", "1,234", "1.234", "1,234.5"],
    ["de-DE", "1.234", "1,234", "1.234,5"],
    ["fr-FR", "1\u202f234", "1,234", "1\u202f234,5"],
    ["ru-RU", "1\u00a0234", "1,234", "1\u00a0234,5"],
  ] as const) {
    const { normalize, decimal } = readingFormat(locale);
    assert.equal(toMetric(normalize(grouped, "mi"), "mi"), "1986");
    assert.equal(normalize(grouped, "km"), "1234");
    assert.equal(normalize(fractional, "km"), "invalid");
    assert.equal(normalize(fractional, "l"), "1.234");
    assert.equal(normalize(combined, "l"), "1234.5");
    assert.equal(normalize(combined, "us"), "1234.5");
    assert.equal(normalize(combined, "uk"), "1234.5");
    for (const unit of ["us", "uk", "l"] as const) {
      const stored = "1.234";
      const shown = fromMetric(stored, unit).replace(".", decimal);
      assert.equal(toMetric(normalize(shown, unit), unit), stored);
    }
  }
});

test("incomplete and malformed groupings cannot become a different valid reading", () => {
  for (const [locale, invalid] of [
    ["en-US", ["1,", "1,2", "1,23", "1,2345", "1,234.", "1.234,5", "1 234,567", "0,001"]],
    ["de-DE", ["1.", "1.2", "1.23", "1.2345", "1.234,", "1,234.5", "0.001"]],
    ["ru-RU", ["1 23", "12 34 567", "1 234.5,6"]],
  ] as const) {
    const { normalize } = readingFormat(locale);
    for (const raw of invalid) {
      for (const unit of ["km", "mi", "l", "us", "uk"] as const) {
        assert.equal(toMetric(normalize(raw, unit), unit), "invalid", raw);
      }
    }
  }
  assert.equal(readingFormat("en-US").normalize("1,234,567", "km"), "1234567");
  assert.equal(readingFormat("ru-RU").normalize("12.34", "l"), "12.34");
  assert.equal(readingFormat("en-US").normalize("", "mi"), "");
});
