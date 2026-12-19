import type {
  CarCheatSheet,
  CarCheatSheetBatteryType,
  CarResponse,
  TiresResponse,
  TireSeason,
} from "@shared/types";
import type { CheatSheetContext, CheatSheetTireSeason } from "./cheat-sheet-cache.ts";
import { tireSetUsage } from "./tires.ts";

export const CHEAT_SHEET_MAX_FIELD_LENGTH = 120;

export const cheatSheetFieldLabels = {
  fluids: {
    engineOil: "Масло ДВС",
    transmission: "КПП / трансмиссия",
    coolant: "Антифриз",
    brakeFluid: "Тормозная жидкость",
    fuelTankLiters: "Объём бака, л",
  },
  wheels: {
    pressureFront: "Давление, перед",
    pressureRear: "Давление, зад",
    pressureLoaded: "Давление с нагрузкой",
    lugTorqueNm: "Момент затяжки, Н·м",
    fasteners: "Болты / гайки",
  },
  wipers: {
    driver: "Дворник, водитель",
    passenger: "Дворник, пассажир",
    rear: "Дворник, задний",
    mount: "Крепление дворников",
  },
  battery: {
    capacityAh: "Ёмкость АКБ, А·ч",
    cca: "Пусковой ток (CCA), А",
    type: "Тип АКБ",
    polarity: "Полярность АКБ",
    dimensions: "Габариты АКБ",
  },
  bulbs: {
    lowBeam: "Лампа ближнего света",
    highBeam: "Лампа дальнего света",
    fog: "ПТФ",
    turnSignal: "Габариты и поворотники",
  },
} as const;

export const batteryTypeLabels: Record<CarCheatSheetBatteryType, string> = {
  "": "",
  agm: "AGM",
  efb: "EFB",
  standard: "Обычный",
};

export const batteryTypeOptions: ReadonlyArray<{ value: CarCheatSheetBatteryType; label: string }> = [
  { value: "", label: "Не выбран" },
  { value: "agm", label: "AGM" },
  { value: "efb", label: "EFB" },
  { value: "standard", label: "Обычный" },
];

export const cheatSheetTireSeasonLabels: Record<TireSeason, string> = {
  summer: "летние",
  winter: "зимние",
};

export interface CheatSheetRow {
  key: string;
  label: string;
  value: string;
}

export interface CheatSheetBlock {
  key: string;
  title?: string;
  rows: CheatSheetRow[];
}

export interface CheatSheetSection {
  key: string;
  title: string;
  blocks: CheatSheetBlock[];
}

export function emptyCarCheatSheet(): CarCheatSheet {
  return {
    fluids: { engineOil: "", transmission: "", coolant: "", brakeFluid: "", fuelTankLiters: "" },
    wheels: { pressureFront: "", pressureRear: "", pressureLoaded: "", lugTorqueNm: "", fasteners: "" },
    wipers: { driver: "", passenger: "", rear: "", mount: "" },
    battery: { capacityAh: "", cca: "", type: "", polarity: "", dimensions: "" },
    bulbs: { lowBeam: "", highBeam: "", fog: "", turnSignal: "" },
  };
}

export function cloneCarCheatSheet(sheet: CarCheatSheet): CarCheatSheet {
  const base = emptyCarCheatSheet();
  return {
    fluids: { ...base.fluids, ...sheet.fluids, fuelTankLiters: sheet.fluids.fuelTankLiters ?? "" },
    wheels: { ...base.wheels, ...sheet.wheels },
    wipers: { ...base.wipers, ...sheet.wipers },
    battery: { ...base.battery, ...sheet.battery },
    bulbs: { ...base.bulbs, ...sheet.bulbs },
  };
}

export function hasCarCheatSheetValues(sheet: CarCheatSheet): boolean {
  const groups: Array<Record<string, string | undefined>> = [
    { ...sheet.fluids },
    { ...sheet.wheels },
    { ...sheet.wipers },
    { ...sheet.battery },
    { ...sheet.bulbs },
  ];
  return groups.some((group) => Object.values(group).some((value) => (value ?? "").trim() !== ""));
}

export function parseTankVolumeLiters(raw?: string): number | null {
  if (typeof raw !== "string") return null;
  // Match the prefix rule in server/internal/domain/car_cheat_sheet.go.
  const match = /^[0-9]+(?:[.,][0-9]+)?/.exec(raw.trim());
  if (!match) return null;
  const value = Number(match[0].replace(",", "."));
  if (!Number.isFinite(value) || value <= 0 || value > 300) return null;
  return value;
}

export function pressureSummary(wheels: CarCheatSheet["wheels"]): string {
  const parts: string[] = [];
  const front = wheels.pressureFront.trim();
  const rear = wheels.pressureRear.trim();
  const loaded = wheels.pressureLoaded.trim();
  if (front) parts.push(`Перед ${front}`);
  if (rear) parts.push(`Зад ${rear}`);
  if (loaded) parts.push(`С нагрузкой ${loaded}`);
  return parts.join(" · ");
}

function row(key: string, label: string, value: string): CheatSheetRow | null {
  const trimmed = value.trim();
  return trimmed ? { key, label, value: trimmed } : null;
}

function compactRows(rows: Array<CheatSheetRow | null>): CheatSheetRow[] {
  return rows.filter((item): item is CheatSheetRow => item !== null);
}

export function buildCheatSheetSections(
  sheet: CarCheatSheet,
  context: Pick<CheatSheetContext, "activeTireSize" | "activeTireSeason"> = {
    activeTireSize: "",
    activeTireSeason: "",
  },
): CheatSheetSection[] {
  const labels = cheatSheetFieldLabels;
  const sections: CheatSheetSection[] = [];

  const stationRows = compactRows([
    row("fluids.engineOil", labels.fluids.engineOil, sheet.fluids.engineOil),
    row("fluids.transmission", labels.fluids.transmission, sheet.fluids.transmission),
    row("fluids.coolant", labels.fluids.coolant, sheet.fluids.coolant),
    row("fluids.brakeFluid", labels.fluids.brakeFluid, sheet.fluids.brakeFluid),
    row("fluids.fuelTankLiters", labels.fluids.fuelTankLiters, sheet.fluids.fuelTankLiters ?? ""),
    row("wheels.pressureSummary", "Давление шин", pressureSummary(sheet.wheels)),
  ]);
  if (stationRows.length > 0) {
    sections.push({
      key: "station",
      title: "На АЗС",
      blocks: [{ key: "station", rows: stationRows }],
    });
  }

  const tireRows = compactRows([
    row("tireSize", "Текущий типоразмер шин", context.activeTireSize),
    row("wheels.pressureFront", labels.wheels.pressureFront, sheet.wheels.pressureFront),
    row("wheels.pressureRear", labels.wheels.pressureRear, sheet.wheels.pressureRear),
    row("wheels.pressureLoaded", labels.wheels.pressureLoaded, sheet.wheels.pressureLoaded),
    row("wheels.lugTorqueNm", labels.wheels.lugTorqueNm, sheet.wheels.lugTorqueNm),
    row("wheels.fasteners", labels.wheels.fasteners, sheet.wheels.fasteners),
  ]);
  if (tireRows.length > 0) {
    sections.push({
      key: "tire",
      title: "На шиномонтаже",
      blocks: [{ key: "tire", rows: tireRows }],
    });
  }

  const storeBlocks: CheatSheetBlock[] = [];
  const wiperRows = compactRows([
    row("wipers.driver", labels.wipers.driver, sheet.wipers.driver),
    row("wipers.passenger", labels.wipers.passenger, sheet.wipers.passenger),
    row("wipers.rear", labels.wipers.rear, sheet.wipers.rear),
    row("wipers.mount", labels.wipers.mount, sheet.wipers.mount),
  ]);
  if (wiperRows.length > 0) {
    storeBlocks.push({ key: "wipers", title: "Дворники", rows: wiperRows });
  }
  const batteryRows = compactRows([
    row("battery.capacityAh", labels.battery.capacityAh, sheet.battery.capacityAh),
    row("battery.cca", labels.battery.cca, sheet.battery.cca),
    row("battery.type", labels.battery.type, batteryTypeLabels[sheet.battery.type] ?? ""),
    row("battery.polarity", labels.battery.polarity, sheet.battery.polarity),
    row("battery.dimensions", labels.battery.dimensions, sheet.battery.dimensions),
  ]);
  if (batteryRows.length > 0) {
    storeBlocks.push({ key: "battery", title: "АКБ", rows: batteryRows });
  }
  const bulbRows = compactRows([
    row("bulbs.lowBeam", labels.bulbs.lowBeam, sheet.bulbs.lowBeam),
    row("bulbs.highBeam", labels.bulbs.highBeam, sheet.bulbs.highBeam),
    row("bulbs.fog", labels.bulbs.fog, sheet.bulbs.fog),
    row("bulbs.turnSignal", labels.bulbs.turnSignal, sheet.bulbs.turnSignal),
  ]);
  if (bulbRows.length > 0) {
    storeBlocks.push({ key: "bulbs", title: "Лампы", rows: bulbRows });
  }
  if (storeBlocks.length > 0) {
    sections.push({ key: "store", title: "В магазине", blocks: storeBlocks });
  }

  return sections;
}

export function activeTireContext(
  tires: TiresResponse | undefined,
  car?: Pick<CarResponse, "odometerKm" | "odometerUpdatedAt">,
): { activeTireSize: string; activeTireSeason: CheatSheetTireSeason } {
  if (!tires) return { activeTireSize: "", activeTireSeason: "" };
  if (car) {
    for (const set of tires.sets) {
      if (tireSetUsage(set, tires.changeovers, car).active) {
        const size = set.size.trim();
        return size
          ? { activeTireSize: size, activeTireSeason: set.season }
          : { activeTireSize: "", activeTireSeason: "" };
      }
    }
  }
  const latest = tires.changeovers[0];
  if (latest) {
    const set = tires.sets.find((item) => item.season === latest.season);
    const size = set?.size.trim() ?? "";
    return size
      ? { activeTireSize: size, activeTireSeason: latest.season }
      : { activeTireSize: "", activeTireSeason: "" };
  }
  const first = tires.sets.find((set) => set.size.trim() !== "");
  return first
    ? { activeTireSize: first.size.trim(), activeTireSeason: first.season }
    : { activeTireSize: "", activeTireSeason: "" };
}
