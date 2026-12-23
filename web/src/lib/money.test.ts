import assert from "node:assert/strict";
import test from "node:test";
import {
  computePricePerLiterKopecks,
  formatConsumption,
  formatKopecks,
  formatLiters,
  formatOdometerKm,
  formatSignedKopecks,
  formatSignedPercent,
  formatWrappableKopecks,
  kopecksToInputString,
  parseLiters,
  parseOdometerKm,
  parseRublesToKopecks,
} from "./money.ts";

test("parseRublesToKopecks parses valid whole and decimal amounts without float drift", () => {
  assert.equal(parseRublesToKopecks("3200"), 320000);
  assert.equal(parseRublesToKopecks("3 200,50"), 320050);
  assert.equal(parseRublesToKopecks("  3\u00A0200.5 "), 320050);
  assert.equal(parseRublesToKopecks("0,01"), 1);
  assert.equal(parseRublesToKopecks("0.10"), 10);
  assert.equal(parseRublesToKopecks("19.99"), 1999);
  assert.equal(parseRublesToKopecks("2940,5"), 294050);
});

test("parseRublesToKopecks rejects zero, negative, >2 decimals, and malformed strings", () => {
  assert.equal(parseRublesToKopecks(""), null);
  assert.equal(parseRublesToKopecks("   "), null);
  assert.equal(parseRublesToKopecks("0"), null);
  assert.equal(parseRublesToKopecks("0,00"), null);
  assert.equal(parseRublesToKopecks("-5"), null);
  assert.equal(parseRublesToKopecks("-100.50"), null);
  assert.equal(parseRublesToKopecks("12.345"), null);
  assert.equal(parseRublesToKopecks("12,345"), null);
  assert.equal(parseRublesToKopecks("abc"), null);
  assert.equal(parseRublesToKopecks("12.3.4"), null);
  assert.equal(parseRublesToKopecks("1000000000"), null);
});

test("formatKopecks formats integer kopecks cleanly", () => {
  assert.equal(formatKopecks(0), "0\u00A0₽");
  assert.equal(formatKopecks(318000), "3\u00A0180\u00A0₽");
  assert.equal(formatKopecks(294050), "2\u00A0940,50\u00A0₽");
  assert.equal(formatKopecks(6557), "65,57\u00A0₽");
  assert.equal(formatKopecks(5), "0,05\u00A0₽");
  assert.equal(formatKopecks(100000000), "1\u00A0000\u00A0000\u00A0₽");
  assert.equal(formatKopecks(6500, { alwaysShowKopecks: true }), "65,00\u00A0₽");
});

test("formatWrappableKopecks only permits wrapping at thousands separators", () => {
  assert.equal(formatWrappableKopecks(9876543210), "98 765 432,10\u00A0₽");
  assert.equal(formatWrappableKopecks(-12345600, { alwaysShowKopecks: true }), "−123 456,00\u00A0₽");
  assert.equal(formatWrappableKopecks(0), "0\u00A0₽");
});

test("kopecksToInputString round-trips with parseRublesToKopecks", () => {
  for (const kopecks of [1, 10, 50, 100, 1205, 294050, 318000, 1180000]) {
    const input = kopecksToInputString(kopecks);
    assert.equal(parseRublesToKopecks(input), kopecks);
  }
  assert.equal(kopecksToInputString(318000), "3180");
  assert.equal(kopecksToInputString(294050), "2940.50");
  assert.equal(kopecksToInputString(1205), "12.05");
});

test("computePricePerLiterKopecks calculates exact rounded kopecks per liter", () => {
  assert.equal(computePricePerLiterKopecks(318000, "48.5"), 6557);
  assert.equal(computePricePerLiterKopecks(318000, "48,5"), 6557);
  assert.equal(computePricePerLiterKopecks(294050, 45), 6534);
  assert.equal(computePricePerLiterKopecks(10000, "0"), null);
  assert.equal(computePricePerLiterKopecks(0, "40"), null);
  assert.equal(computePricePerLiterKopecks(10000, "abc"), null);
});

test("liters, odometer, and display formatters handle edge cases", () => {
  assert.equal(parseLiters("48,5"), 48.5);
  assert.equal(parseLiters("0"), null);
  assert.equal(parseLiters("-10"), null);
  assert.equal(parseOdometerKm("84 200"), 84200);
  assert.equal(parseOdometerKm("0"), null);
  assert.equal(parseOdometerKm("10000000"), null);
  assert.equal(formatOdometerKm(84200), "84\u00A0200\u00A0км");
  assert.equal(formatLiters(48.5), "48,5\u00A0л");
  assert.equal(formatLiters(45), "45\u00A0л");
  assert.equal(formatConsumption(9.3), "9,3\u00A0л/100\u00A0км");
});

test("formatSignedKopecks and formatSignedPercent format cleanly", () => {
  assert.equal(formatSignedKopecks(0), "0 ₽");
  assert.match(formatSignedKopecks(320000), /^\+3[\s\u00A0]200\s₽$/);
  assert.match(formatSignedKopecks(-15050), /^−150,50\s₽$/);

  assert.equal(formatSignedPercent(null), null);
  assert.equal(formatSignedPercent(0), "0%");
  assert.equal(formatSignedPercent(29), "+29%");
  assert.equal(formatSignedPercent(-12), "−12%");
});
