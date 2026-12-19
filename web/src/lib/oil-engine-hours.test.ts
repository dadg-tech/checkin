import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AVG_SPEED_KMH,
  DEFAULT_TARGET_ENGINE_HOURS,
  clampOilEngineHoursConfig,
  computeOilEngineHours,
  isEngineOilMaintenanceItem,
  loadOilEngineHoursConfig,
  oilEngineHoursStorageKey,
  saveOilEngineHoursConfig,
} from "./oil-engine-hours.ts";

const oilItem = {
  kind: "service" as const,
  title: "Замена масла ДВС",
  intervalKm: 10_000,
  kmRemaining: 5_000,
  lastDoneOdometerKm: null,
};

test("engine oil detection accepts motor oil and rejects other fluids, gearboxes and documents", () => {
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Замена масла ДВС" }), true);
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Моторное масло" }), true);
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Engine oil" }), true);
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Масло в АКПП" }), false);
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Масло редуктора" }), false);
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Тормозная жидкость" }), false);
  assert.equal(isEngineOilMaintenanceItem({ kind: "service", title: "Масло DSG" }), false);
  assert.equal(isEngineOilMaintenanceItem({ kind: "document", title: "Замена масла ДВС" }), false);
});

test("computeOilEngineHours derives hours and status from mileage in city traffic", () => {
  const config = { avgSpeedKmh: 25, targetHours: 250 };
  const normal = computeOilEngineHours(oilItem, undefined, config);
  assert.ok(normal);
  assert.equal(normal.kmDriven, 5_000);
  assert.equal(normal.engineHours, 200);
  assert.equal(normal.targetHours, 250);
  assert.equal(normal.hoursRemaining, 50);
  assert.equal(normal.percent, 80);
  assert.equal(normal.status, "due_soon");
  assert.equal(normal.avgSpeedKmh, 25);

  const overdue = computeOilEngineHours({ ...oilItem, kmRemaining: 3_000 }, undefined, config);
  assert.ok(overdue);
  assert.equal(overdue.kmDriven, 7_000);
  assert.equal(overdue.engineHours, 280);
  assert.equal(overdue.percent, 100);
  assert.equal(overdue.status, "overdue");
});

test("computeOilEngineHours prefers the odometer delta and falls back to km remaining", () => {
  const config = { avgSpeedKmh: 28, targetHours: 250 };
  const fromOdometer = computeOilEngineHours(
    { ...oilItem, kmRemaining: 1_000, lastDoneOdometerKm: 95_000 },
    100_000,
    config,
  );
  assert.ok(fromOdometer);
  assert.equal(fromOdometer.kmDriven, 5_000);
  assert.equal(fromOdometer.engineHours, Math.round(5_000 / 28));

  const fromRemaining = computeOilEngineHours(
    { ...oilItem, kmRemaining: 5_000, lastDoneOdometerKm: null },
    undefined,
    config,
  );
  assert.ok(fromRemaining);
  assert.equal(fromRemaining.kmDriven, 5_000);

  const staleOdometer = computeOilEngineHours(
    { ...oilItem, kmRemaining: 5_000, lastDoneOdometerKm: 100_000 },
    90_000,
    config,
  );
  assert.ok(staleOdometer);
  assert.equal(staleOdometer.kmDriven, 5_000);

  const overdueFallback = computeOilEngineHours(
    { ...oilItem, lastDoneOdometerKm: null, intervalKm: 7_500, kmRemaining: -500 },
    undefined,
    config,
  );
  assert.ok(overdueFallback);
  assert.equal(overdueFallback.kmDriven, 8_000);
  assert.equal(overdueFallback.engineHours, 286);
  assert.equal(overdueFallback.status, "overdue");
});

test("computeOilEngineHours returns null for missing km or non-oil items", () => {
  const config = { avgSpeedKmh: 28, targetHours: 250 };
  assert.equal(
    computeOilEngineHours({ ...oilItem, intervalKm: null, kmRemaining: null }, 100_000, config),
    null,
  );
  assert.equal(
    computeOilEngineHours({ ...oilItem, intervalKm: null }, undefined, config),
    null,
  );
  assert.equal(
    computeOilEngineHours({ ...oilItem, title: "Масло в АКПП" }, 100_000, config),
    null,
  );
});

test("config storage clamps bounds and falls back to defaults safely", () => {
  const memory = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
    removeItem: (key: string) => {
      memory.delete(key);
    },
    clear: () => memory.clear(),
    key: () => null,
    get length() {
      return memory.size;
    },
  } as Storage;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage },
  });

  try {
    assert.deepEqual(loadOilEngineHoursConfig(1), {
      avgSpeedKmh: DEFAULT_AVG_SPEED_KMH,
      targetHours: DEFAULT_TARGET_ENGINE_HOURS,
    });

    saveOilEngineHoursConfig(1, { avgSpeedKmh: 5, targetHours: 900 });
    assert.equal(memory.get(oilEngineHoursStorageKey(1)), JSON.stringify({ avgSpeedKmh: 10, targetHours: 500 }));
    assert.deepEqual(loadOilEngineHoursConfig(1), { avgSpeedKmh: 10, targetHours: 500 });

    saveOilEngineHoursConfig(2, { avgSpeedKmh: 38, targetHours: 300 });
    assert.deepEqual(loadOilEngineHoursConfig(2), { avgSpeedKmh: 38, targetHours: 300 });

    memory.set(oilEngineHoursStorageKey(3), "{broken");
    assert.deepEqual(loadOilEngineHoursConfig(3), {
      avgSpeedKmh: DEFAULT_AVG_SPEED_KMH,
      targetHours: DEFAULT_TARGET_ENGINE_HOURS,
    });

    memory.set(oilEngineHoursStorageKey(4), JSON.stringify({ avgSpeedKmh: 200, targetHours: 1 }));
    assert.deepEqual(loadOilEngineHoursConfig(4), { avgSpeedKmh: 140, targetHours: 100 });

    assert.deepEqual(clampOilEngineHoursConfig(undefined), {
      avgSpeedKmh: DEFAULT_AVG_SPEED_KMH,
      targetHours: DEFAULT_TARGET_ENGINE_HOURS,
    });
    assert.deepEqual(clampOilEngineHoursConfig({ avgSpeedKmh: Number.NaN, targetHours: Number.NaN }), {
      avgSpeedKmh: DEFAULT_AVG_SPEED_KMH,
      targetHours: DEFAULT_TARGET_ENGINE_HOURS,
    });
  } finally {
    if (originalWindow) {
      Object.defineProperty(globalThis, "window", originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  }
});
