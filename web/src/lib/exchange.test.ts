import assert from "node:assert/strict";
import test from "node:test";
import { exchangeToKopecks } from "./exchange.ts";

test("manual exchange rounds once and accepts decimal commas", () => {
  assert.equal(exchangeToKopecks("1,25", "93.5"), 11688);
  assert.equal(exchangeToKopecks("1000", "0,003511"), 351);
  assert.equal(exchangeToKopecks("0.01", "0.5"), 1);
  for (const rate of ["0", "-1", "1e3", "", "0.0000001", "10000000"]) {
    assert.equal(exchangeToKopecks("11", rate), null);
  }
});
