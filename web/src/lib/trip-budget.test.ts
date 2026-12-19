import assert from "node:assert/strict";
import test from "node:test";
import { tripBudget } from "./trip-budget.ts";

const trip = { distance: "1 000", consumption: "8,5", price: "60.25", extras: "555,30", people: "3" };

test("trip totals include extras once and split the full amount, including the driver", () => {
  assert.deepEqual(tripBudget(trip), { liters: 85, totalKopecks: 567655, shareKopecks: 189218 });
});

test("fractional kilometres and fuel round only at the final kopeck", () => {
  for (const extras of ["", "0", "0,00"]) {
    assert.deepEqual(tripBudget({ ...trip, distance: "1,5", consumption: "7", price: "60,05", extras, people: "" }),
      { liters: 0.105, totalKopecks: 631, shareKopecks: null });
  }
  assert.equal(tripBudget({ ...trip, distance: "1", consumption: "5", price: "60,10", extras: "0" })?.totalKopecks, 301);
});

test("incomplete or invalid trip inputs never keep a previous result", () => {
  assert.equal(tripBudget({ ...trip, price: "" }), null);
  for (const [field, value] of Object.entries({ distance: "-1", price: "1,001", consumption: "0", extras: "-5", people: "2.5" })) {
    assert.equal(tripBudget({ ...trip, [field]: value })?.field, field);
  }
  assert.equal(tripBudget({ ...trip, people: "0" })?.field, "people");
  assert.ok(tripBudget({ ...trip, distance: "9999999", consumption: "9999", price: "100000000" })?.error);
});

test("grouped miles use the selected region throughout a trip budget", () => {
  const units = { distance: "mi", economy: "mpg-us", volume: "us" } as const;
  const inputs = { distance: "1,234", price: "3.99", consumption: "30", extras: "", people: "1" };
  assert.equal(tripBudget(inputs, units, "en-US")?.totalKopecks, 16412);
  assert.equal(tripBudget({ ...inputs, distance: "1.234", price: "3,99" }, units, "de-DE")?.totalKopecks, 16412);
  assert.equal(tripBudget({ ...inputs, distance: "1,23" }, units, "en-US")?.field, "distance");
});
