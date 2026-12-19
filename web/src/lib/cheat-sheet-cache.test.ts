import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { CarCheatSheet } from "@shared/types";
import {
  CHEAT_SHEET_CACHE_PREFIX,
  cheatSheetCacheKey,
  clearOfflineCheatSheets,
  clearOfflineCheatSheetsForUser,
  loadOfflineCheatSheet,
  parseOfflineCheatSheet,
  saveOfflineCheatSheet,
  type CheatSheetContext,
} from "./cheat-sheet-cache.ts";
import { clearOfflineEnvelope } from "./offline-envelope.ts";
const sheet: CarCheatSheet = {
  fluids: {
    engineOil: "VW 504 00, 4,8 л",
    transmission: "",
    coolant: "G12++",
    brakeFluid: "",
  },
  wheels: {
    pressureFront: "2.4",
    pressureRear: "2.6",
    pressureLoaded: "",
    lugTorqueNm: "140",
    fasteners: "",
  },
  wipers: { driver: "600", passenger: "600", rear: "", mount: "" },
  battery: { capacityAh: "92", cca: "680", type: "agm", polarity: "", dimensions: "" },
  bulbs: { lowBeam: "H7", highBeam: "", fog: "", turnSignal: "" },
  updatedAt: "2026-12-16T10:00:00Z",
};

const context: CheatSheetContext = {
  vin: "WVGZZZ5NZKW123456",
  engine: "B48B20",
  plate: "А 418 МР 777",
  activeTireSize: "225/45 R17",
  activeTireSeason: "summer",
};

function storage(t: TestContext) {
  const values = new Map<string, string>();
  const localStorage = {
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { localStorage },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  return localStorage;
}

test("cheat sheet cache round-trips sheet and car context under user/car key", (t) => {
  const local = storage(t);
  assert.equal(cheatSheetCacheKey(7, 12), `${CHEAT_SHEET_CACHE_PREFIX}7:12`);
  assert.equal(cheatSheetCacheKey(7, 12), "checkin:cheat-sheet:v1:7:12");
  assert.equal(saveOfflineCheatSheet({ userId: 7, carId: 12, sheet, context, savedAt: 1234 }), true);
  const raw = local.getItem("checkin:cheat-sheet:v1:7:12");
  assert.ok(raw);
  const loaded = loadOfflineCheatSheet(7, 12);
  assert.equal(loaded?.version, 1);
  assert.equal(loaded?.savedAt, 1234);
  assert.equal(loaded?.userId, 7);
  assert.equal(loaded?.carId, 12);
  assert.deepEqual(loaded?.sheet, sheet);
  assert.deepEqual(loaded?.context, context);
  assert.equal(loadOfflineCheatSheet(8, 12), null);
  assert.equal(loadOfflineCheatSheet(7, 13), null);
  assert.equal(parseOfflineCheatSheet(raw)?.sheet.battery.type, "agm");
});

test("cheat sheet cache rejects corrupt, mismatched and invalid data", (t) => {
  const local = storage(t);
  saveOfflineCheatSheet({ userId: 7, carId: 12, sheet, context, savedAt: 1234 });
  const valid = JSON.parse(local.getItem("checkin:cheat-sheet:v1:7:12")!) as Record<string, unknown>;
  assert.ok(parseOfflineCheatSheet(JSON.stringify(valid)));
  assert.equal(parseOfflineCheatSheet("{"), null);
  assert.equal(parseOfflineCheatSheet(JSON.stringify({ ...valid, version: 2 })), null);
  assert.equal(parseOfflineCheatSheet(JSON.stringify({ ...valid, extra: true })), null);
  assert.equal(parseOfflineCheatSheet(JSON.stringify({ ...valid, context: { ...context, activeTireSeason: "all" } })), null);
  assert.equal(parseOfflineCheatSheet(JSON.stringify({
    ...valid,
    sheet: { ...sheet, battery: { ...sheet.battery, type: "lithium" } },
  })), null);
  assert.equal(parseOfflineCheatSheet(JSON.stringify({
    ...valid,
    sheet: { ...sheet, fluids: { ...sheet.fluids, engineOil: 42 } },
  })), null);
  assert.equal(parseOfflineCheatSheet(JSON.stringify({
    ...valid,
    sheet: { ...sheet, unknown: true },
  })), null);
  assert.equal(saveOfflineCheatSheet({
    userId: 0, carId: 12, sheet, context,
  }), false);

  local.setItem("checkin:cheat-sheet:v1:7:12", JSON.stringify({ ...valid, userId: 8 }));
  assert.equal(loadOfflineCheatSheet(7, 12), null);
  assert.equal(local.getItem("checkin:cheat-sheet:v1:7:12"), null);

  local.setItem("checkin:cheat-sheet:v1:7:12", "{broken");
  assert.equal(loadOfflineCheatSheet(7, 12), null);
  assert.equal(local.getItem("checkin:cheat-sheet:v1:7:12"), null);
});

test("clearing offline data removes every cached cheat sheet", (t) => {
  const local = storage(t);
  saveOfflineCheatSheet({ userId: 7, carId: 12, sheet, context });
  saveOfflineCheatSheet({ userId: 7, carId: 13, sheet, context });
  local.setItem("checkin:offline-envelope:v1", "sentinel");
  clearOfflineCheatSheets();
  assert.equal(local.getItem("checkin:cheat-sheet:v1:7:12"), null);
  assert.equal(local.getItem("checkin:cheat-sheet:v1:7:13"), null);
  assert.equal(local.getItem("checkin:offline-envelope:v1"), "sentinel");

  saveOfflineCheatSheet({ userId: 7, carId: 12, sheet, context });
  clearOfflineEnvelope();
  assert.equal(local.getItem("checkin:cheat-sheet:v1:7:12"), null);
  assert.equal(local.getItem("checkin:offline-envelope:v1"), null);
});

test("offline cache validator rejects contract-violating fields and timestamps", () => {
  const base = { version: 1, savedAt: 1700000000000, userId: 7, carId: 12, sheet, context };
  assert.notEqual(parseOfflineCheatSheet(JSON.stringify(base)), null);

  const tooLong = { ...base, sheet: { ...sheet, fluids: { ...sheet.fluids, engineOil: "a".repeat(121) } } };
  assert.equal(parseOfflineCheatSheet(JSON.stringify(tooLong)), null);

  const withNewline = { ...base, sheet: { ...sheet, fluids: { ...sheet.fluids, engineOil: "5W-30\nbad" } } };
  assert.equal(parseOfflineCheatSheet(JSON.stringify(withNewline)), null);

  const badTimestamp = { ...base, sheet: { ...sheet, updatedAt: "not-a-date" } };
  assert.equal(parseOfflineCheatSheet(JSON.stringify(badTimestamp)), null);

  const nanoTimestamp = { ...base, sheet: { ...sheet, updatedAt: "2026-12-16T21:15:00.123456789Z" } };
  assert.notEqual(parseOfflineCheatSheet(JSON.stringify(nanoTimestamp)), null);

  const withTank = { ...base, sheet: { ...sheet, fluids: { ...sheet.fluids, fuelTankLiters: "59" } } };
  const parsedWithTank = parseOfflineCheatSheet(JSON.stringify(withTank));
  assert.equal(parsedWithTank?.sheet.fluids.fuelTankLiters, "59");
});

test("clearOfflineCheatSheetsForUser clears only the target account keys", (t) => {
  const local = storage(t);
  saveOfflineCheatSheet({ userId: 7, carId: 12, sheet, context });
  saveOfflineCheatSheet({ userId: 9, carId: 12, sheet, context });
  clearOfflineCheatSheetsForUser(7);
  assert.equal(local.getItem("checkin:cheat-sheet:v1:7:12"), null);
  assert.notEqual(local.getItem("checkin:cheat-sheet:v1:9:12"), null);
});
