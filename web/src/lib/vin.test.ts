import assert from "node:assert/strict";
import archive from "./bmw-archive.ts";
import test from "node:test";
import { lookupBMW } from "./bmw-catalog.ts";
import { normalizeVin } from "./vin.ts";

test("VIN нормализуется как в паспорте, до преобразования регистра проверяется ASCII", () => {
  assert.equal(normalizeVin("  wbavb71070va00000  "), "WBAVB71070VA00000");
  assert.equal(normalizeVin("1hgcm82650a000000"), "1HGCM82650A000000");
  for (const vin of ["", "VA00000", "WBAVB71070VA000000", "WBAVB71070V 00000",
    ...[..."IOQioqſıА-"].map((char) => "WBAVB71070VA0000" + char)]) {
    assert.equal(normalizeVin(vin), null, vin);
    assert.equal(lookupBMW(vin), undefined, vin);
  }
});

test("по точному коду BMW находятся модель, кузов и известное семейство двигателя", () => {
  assert.deepEqual(lookupBMW(" wba3a9c070va00000 "), { name: "BMW 335i", chassis: "F30", engine: "N55" });
  if (archive.length) {
    assert.deepEqual(lookupBMW(" wbavb71070va00000 "), { name: "BMW 335i", chassis: "E90", engine: "N54" });
    assert.deepEqual(lookupBMW("WBSBL93000A123456"), { name: "BMW M3", chassis: "E46", engine: "S54" });
  } else {
    assert.equal(lookupBMW("WBSBL93000A123456"), undefined);
  }
  for (const [prefix, model, chassis, engine] of [
    ["X4XJC59", "520d xDrive", "G30", "B47"],
    ["WBA11DY", "320d", "G20", ""],
    ["5UXWX7C", "X3 xDrive35i", "F25", "N55"],
  ]) {
    assert.deepEqual(lookupBMW(prefix + "000A123456"), { name: `BMW ${model}`, chassis, engine }, prefix);
  }
});

test("нет подстановки по одному префиксу, части кода или коду другой марки", () => {
  for (const prefix of ["WBAZZZZ", "WBA5V7Z", "WVW5V71", "WMW5V71", "WB15V71", "WBA5R1R"]) {
    assert.equal(lookupBMW(prefix + "000A123456"), undefined, prefix);
  }
});
