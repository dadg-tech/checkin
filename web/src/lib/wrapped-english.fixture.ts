import assert from "node:assert/strict";
import test from "node:test";

test("an English yearly recap uses the vehicle currency and the chosen distance and fuel units", async (context) => {
  // Load the preferences before importing modules that read them on startup.
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const settings = new Map([
    ["checkin.language", "en"],
    ["checkin.region.v1", JSON.stringify({ region: "en-US", distance: "mi", volume: "us", economy: "mpg-us" })],
  ]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => settings.get(key) ?? null },
  });
  context.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const { buildWrapped } = await import("./wrapped.ts");
  const { setWorkspaceCurrency } = await import("./money.ts");
  setWorkspaceCurrency("USD");
  const card = buildWrapped("Test Car", "year", {
    month: "2026-09",
    distanceKm: 16_093,
    totalLiters: 378.541,
    totalKopecks: 120_045,
    entryCount: 24,
    fuelCount: 2,
    serviceVisitCount: 21,
    byCategory: [{ category: "wash", count: 1, totalKopecks: 1_200, sharePercent: 1 }],
    costPerKmKopecks: null,
    costPerDayKopecks: null,
    trackingStartedOn: null,
    availableMonths: [],
  });
  assert.ok(card);
  const text = card.text.replaceAll("\u00a0", " ");
  assert.doesNotMatch(JSON.stringify(card), /[А-Яа-я₽]/);
  for (const piece of ["Test Car in 2026", "9,999.7 mi", "100 US gal", "1 wash", "21 service visits", "1,200.45 USD"]) {
    assert.ok(text.includes(piece), `missing ${piece}`);
  }
});
