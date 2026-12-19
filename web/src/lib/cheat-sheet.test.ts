import assert from "node:assert/strict";
import test from "node:test";
import type { CarCheatSheet, TiresResponse } from "@shared/types";
import {
  activeTireContext,
  batteryTypeLabels,
  batteryTypeOptions,
  buildCheatSheetSections,
  cheatSheetFieldLabels,
  cloneCarCheatSheet,
  emptyCarCheatSheet,
  hasCarCheatSheetValues,
  parseTankVolumeLiters,
  pressureSummary,
} from "./cheat-sheet.ts";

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

test("CarCheatSheet view model hides empty fields and labels battery type choices", () => {
  const empty = emptyCarCheatSheet();
  assert.equal(hasCarCheatSheetValues(empty), false);
  assert.deepEqual(buildCheatSheetSections(empty), []);

  const efb = batteryTypeOptions.find((option) => option.value === "efb")?.value ?? "efb";
  const sheet = {
    ...empty,
    fluids: { ...empty.fluids, engineOil: " 5W-30 " },
    wheels: { ...empty.wheels, pressureFront: "2.4" },
    battery: { ...empty.battery, type: efb },
  };
  const sections = buildCheatSheetSections(sheet, { activeTireSize: "", activeTireSeason: "" });
  assert.deepEqual(sections.map((section) => section.title), ["На АЗС", "На шиномонтаже", "В магазине"]);
  assert.equal(sections[0]?.blocks[0]?.rows[0]?.value, "5W-30");
  assert.equal(sections[0]?.blocks[0]?.rows[0]?.label, cheatSheetFieldLabels.fluids.engineOil);
  assert.equal(sections[1]?.blocks[0]?.rows.some((row) => row.key === "wheels.fasteners"), false);
  const storeBlocks = sections[2]?.blocks ?? [];
  assert.deepEqual(storeBlocks.map((block) => block.title), ["АКБ"]);
  assert.equal(storeBlocks[0]?.rows.find((row) => row.key === "battery.type")?.value, "EFB");
  assert.equal(batteryTypeLabels.standard, "Обычный");
  assert.deepEqual(batteryTypeOptions.map((option) => option.value), ["", "agm", "efb", "standard"]);
  assert.equal(cheatSheetFieldLabels.fluids.fuelTankLiters, "Объём бака, л");
  assert.equal(emptyCarCheatSheet().fluids.fuelTankLiters, "");
});

test("fuel tank volume has a station row and safe clone for legacy sheets", () => {
  const legacy = {
    ...emptyCarCheatSheet(),
    fluids: {
      engineOil: "5W-30",
      transmission: "",
      coolant: "",
      brakeFluid: "",
    },
  } as CarCheatSheet;
  const cloned = cloneCarCheatSheet(legacy);
  assert.equal(cloned.fluids.fuelTankLiters, "");
  assert.equal(hasCarCheatSheetValues(legacy), true);

  const withTank = cloneCarCheatSheet({
    ...emptyCarCheatSheet(),
    fluids: { ...emptyCarCheatSheet().fluids, fuelTankLiters: "60 л" },
  });
  const station = buildCheatSheetSections(withTank)[0]!.blocks[0]!.rows;
  assert.deepEqual(station.find((item) => item.key === "fluids.fuelTankLiters"), {
    key: "fluids.fuelTankLiters",
    label: "Объём бака, л",
    value: "60 л",
  });
});

test("parseTankVolumeLiters accepts common units and rejects invalid values", () => {
  assert.equal(parseTankVolumeLiters("60"), 60);
  assert.equal(parseTankVolumeLiters("60 л"), 60);
  assert.equal(parseTankVolumeLiters("60л"), 60);
  assert.equal(parseTankVolumeLiters("60 l"), 60);
  assert.equal(parseTankVolumeLiters("60.5 л"), 60.5);
  assert.equal(parseTankVolumeLiters(" 60,5 л "), 60.5);
  assert.equal(parseTankVolumeLiters("60.5"), 60.5);
  assert.equal(parseTankVolumeLiters("300"), 300);
  assert.equal(parseTankVolumeLiters("60 л."), 60);

  assert.equal(parseTankVolumeLiters(undefined), null);
  assert.equal(parseTankVolumeLiters(""), null);
  assert.equal(parseTankVolumeLiters("0"), null);
  assert.equal(parseTankVolumeLiters("-60"), null);
  assert.equal(parseTankVolumeLiters("300.1"), null);
  assert.equal(parseTankVolumeLiters("шестьдесят"), null);
});

test("activeTireContext does not show summer size when winter set is mounted without size", () => {
  const tires: TiresResponse = {
    sets: [
      { season: "summer", model: "Michelin", size: "225/45 R17", purchaseDate: null, storageLocation: "" },
      { season: "winter", model: "Nokian", size: "", purchaseDate: null, storageLocation: "" },
    ],
    changeovers: [
      { id: 10, season: "winter", date: "2026-11-15", odometerKm: 50000 },
    ],
  };
  assert.deepEqual(
    activeTireContext(tires, { odometerKm: 52000, odometerUpdatedAt: "2026-12-01" }),
    { activeTireSize: "", activeTireSeason: "" },
  );
  assert.deepEqual(
    activeTireContext(tires),
    { activeTireSize: "", activeTireSeason: "" },
  );
});

test("view sections group filled values by real-world scenario", () => {
  assert.equal(pressureSummary(emptyCarCheatSheet().wheels), "");

  const sections = buildCheatSheetSections(sheet, { activeTireSize: "225/45 R17", activeTireSeason: "summer" });
  const station = sections[0]!.blocks[0]!.rows;
  assert.deepEqual(station.map((item) => item.label), ["Масло ДВС", "Антифриз", "Давление шин"]);
  assert.equal(station.find((item) => item.key === "wheels.pressureSummary")?.value, "Перед 2.4 · Зад 2.6");
  const tire = sections[1]!.blocks[0]!.rows;
  assert.equal(tire[0]?.key, "tireSize");
  assert.equal(tire[0]?.value, "225/45 R17");
  assert.ok(tire.some((item) => item.key === "wheels.lugTorqueNm"));
  const store = sections[2]!.blocks;
  assert.deepEqual(store.map((block) => block.title), ["Дворники", "АКБ", "Лампы"]);
  assert.equal(store[1]!.rows.find((item) => item.key === "battery.type")?.value, "AGM");
  assert.equal(store[2]!.rows.find((item) => item.key === "bulbs.lowBeam")?.value, "H7");
});

test("draft clone drops updatedAt and active tire context prefers mounted set", () => {
  const clone = cloneCarCheatSheet(sheet);
  assert.equal("updatedAt" in clone, false);
  assert.equal(clone.fluids.engineOil, sheet.fluids.engineOil);
  clone.fluids.engineOil = "changed";
  assert.equal(sheet.fluids.engineOil, "VW 504 00, 4,8 л");

  assert.deepEqual(activeTireContext(undefined), { activeTireSize: "", activeTireSeason: "" });
  assert.deepEqual(activeTireContext({
    sets: [
      { season: "summer", model: "Летние", size: "225/45 R17", purchaseDate: null, storageLocation: "" },
      { season: "winter", model: "Зимние", size: "205/55 R16", purchaseDate: null, storageLocation: "" },
    ],
    changeovers: [{ id: 1, season: "winter", date: "2026-11-01", odometerKm: 80000 }],
  }, { odometerKm: 84000, odometerUpdatedAt: "2026-12-01" }), {
    activeTireSize: "205/55 R16",
    activeTireSeason: "winter",
  });
  assert.deepEqual(activeTireContext({
    sets: [
      { season: "summer", model: "", size: " 225/45 R17 ", purchaseDate: null, storageLocation: "" },
    ],
    changeovers: [],
  }), { activeTireSize: "225/45 R17", activeTireSeason: "summer" });
});
