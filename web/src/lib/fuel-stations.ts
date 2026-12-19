import { t } from "./i18n.ts";
import type { Expense, ExpenseLineItem } from "@shared/types";

export const FUEL_STATION_BRANDS = [
  { id: "lukoil", label: t("fuel-stations.lukoil") },
  { id: "gazpromneft", label: t("fuel-stations.gazpromNeft") },
  { id: "rosneft", label: t("fuel-stations.rosneft") },
  { id: "tatneft", label: t("fuel-stations.tatneft") },
  { id: "bashneft", label: t("fuel-stations.bashneft") },
  { id: "shell", label: t("fuel-stations.shell") },
  { id: "trassa", label: t("fuel-stations.trassa") },
  { id: "neftmagistral", label: t("fuel-stations.neftmagistral") },
  { id: "eka", label: t("fuel-stations.eka") },
  { id: "bp", label: "BP" },
  { id: "yandex", label: t("fuel-stations.yandexFuel") },
  { id: "gazprom", label: t("fuel-stations.gazprom") },
  { id: "opti", label: t("fuel-stations.opti") },
  { id: "irbis", label: t("fuel-stations.irbis") },
  { id: "taif", label: t("fuel-stations.taif") },
] as const;

export type FuelStationBrandId = (typeof FUEL_STATION_BRANDS)[number]["id"];

export const FUEL_GRADES = [
  { id: "ai92", label: t("fuel-stations.ai92") },
  { id: "ai95", label: t("fuel-stations.ai95") },
  { id: "ai95plus", label: t("fuel-stations.ai952") },
  { id: "ai98", label: t("fuel-stations.ai98") },
  { id: "ai100", label: t("fuel-stations.ai100") },
  { id: "dt", label: t("fuel-stations.diesel") },
  { id: "gas", label: t("fuel-stations.gasLPG") },
] as const;

export type FuelGradeId = (typeof FUEL_GRADES)[number]["id"];

const BRAND_LABELS = new Map<FuelStationBrandId, string>(
  FUEL_STATION_BRANDS.map((brand) => [brand.id, brand.label]),
);

const GRADE_LABELS = new Map<FuelGradeId, string>(
  FUEL_GRADES.map((grade) => [grade.id, grade.label]),
);

const BRAND_ALIASES: Record<FuelStationBrandId, readonly string[]> = {
  lukoil: ["Лукойл", "Lukoil"],
  gazpromneft: ["Газпромнефть", "Газпром нефть", "ГПН", "GPN"],
  rosneft: ["Роснефть", "Rosneft"],
  tatneft: ["Татнефть", "Tatneft"],
  bashneft: ["Башнефть", "Bashneft"],
  shell: ["Teboil", "Шелл", "Shell"],
  trassa: ["Трасса"],
  neftmagistral: ["Нефтьмагистраль", "Нефть-магистраль"],
  eka: ["ЕКА", "EKA"],
  bp: ["BP"],
  yandex: ["Яндекс Заправки", "Яндекс.Заправки", "Yandex Заправки"],
  gazprom: ["Газпром"],
  opti: ["Опти"],
  irbis: ["Ирбис"],
  taif: ["ТАИФ"],
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Cyrillic-aware word boundaries: an alias must not be glued to another letter or digit.
function wordPattern(alias: string): RegExp {
  const body = escapeRegExp(alias.toLocaleLowerCase("ru")).replace(/ +/g, "[\\s.-]+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "iu");
}

const COMPILED_BRAND_ALIASES = Object.entries(BRAND_ALIASES)
  .flatMap(([id, aliases]) =>
    aliases.map((alias) => ({
      id: id as FuelStationBrandId,
      length: alias.length,
      pattern: wordPattern(alias),
    })),
  )
  // Longest aliases first so «Газпромнефть» wins over «Газпром» at the same position.
  .sort((a, b) => b.length - a.length);

const AI_GRADE_PATTERN = /(?<![\p{L}\p{N}])[аa][иi][\s-]*(100|98|95|92)(\s*\+)?(?!\p{N})(?![.,]\d)(?!\s*(?:л(?![\p{L}])|l(?![\p{L}])|литр|км|km|руб|₽|тыс))/iu;
const DIESEL_PATTERN = /(?<![\p{L}\p{N}])(?:дт(?![\p{L}\p{N}])|дизел\p{L}*|diesel(?![\p{L}\p{N}]))/iu;
const GAS_PATTERN = /(?<![\p{L}\p{N}])(?:газ(?![\p{L}\p{N}])|пропан(?![\p{L}\p{N}])|метан(?![\p{L}\p{N}])|lpg(?![\p{L}\p{N}])|cng(?![\p{L}\p{N}]))/iu;
// Standalone octane numbers ("95", "95 G-Drive", "100 ЭКТО") need guards against
// decimals, dates, prices, odometer readings, volumes and other numbers.
const STANDALONE_OCTANE_PATTERN = new RegExp(
  String.raw`(?<![\p{L}\p{N}/:-])(?<!\d[.,])(100|98|95|92)(\s*\+)?` +
  String.raw`(?![\p{L}\p{N}/:-])(?![.,]\d)(?!\s*\d)` +
  String.raw`(?!\s*(?:л(?![\p{L}])|l(?![\p{L}])|литр|км|km|руб|₽|р(?![а-яёa-z])|тыс))`,
  "giu",
);
const FUEL_NUMBER_SIGN = /[№#]\s*$/u;

function findStandaloneOctane(text: string): { grade: FuelGradeId; index: number } | null {
  STANDALONE_OCTANE_PATTERN.lastIndex = 0;
  let match = STANDALONE_OCTANE_PATTERN.exec(text);
  while (match) {
    const index = match.index;
    if (!FUEL_NUMBER_SIGN.test(text.slice(0, index))) {
      return { grade: octaneToGrade(match[1] ?? "", match[2]), index };
    }
    match = STANDALONE_OCTANE_PATTERN.exec(text);
  }
  return null;
}

export type FuelMetadataSource = {
  comment?: string | null;
  subcategory?: string | null;
  lineItems?: readonly Pick<ExpenseLineItem, "name">[] | null;
};

export function fuelStationBrandLabel(id: FuelStationBrandId): string {
  return BRAND_LABELS.get(id) ?? id;
}

export function fuelGradeLabel(id: FuelGradeId): string {
  return GRADE_LABELS.get(id) ?? id;
}

export function detectFuelStationBrand(text: string): FuelStationBrandId | null {
  if (!text) return null;
  let best: { id: FuelStationBrandId; index: number } | null = null;
  for (const alias of COMPILED_BRAND_ALIASES) {
    const match = alias.pattern.exec(text);
    if (!match) continue;
    if (best === null || match.index < best.index) {
      best = { id: alias.id, index: match.index };
      if (best.index === 0) break;
    }
  }
  return best?.id ?? null;
}

function octaneToGrade(octane: string, plus: string | undefined): FuelGradeId {
  switch (octane) {
    case "100":
      return "ai100";
    case "98":
      return "ai98";
    case "92":
      return "ai92";
    default:
      return plus ? "ai95plus" : "ai95";
  }
}

export function detectFuelGrade(text: string): FuelGradeId | null {
  if (!text) return null;
  const explicit: { grade: FuelGradeId; index: number }[] = [];

  const ai = AI_GRADE_PATTERN.exec(text);
  if (ai) explicit.push({ grade: octaneToGrade(ai[1] ?? "", ai[2]), index: ai.index });
  const diesel = DIESEL_PATTERN.exec(text);
  if (diesel) explicit.push({ grade: "dt", index: diesel.index });
  const gas = GAS_PATTERN.exec(text);
  if (gas) explicit.push({ grade: "gas", index: gas.index });

  // Explicit markers such as "АИ-95", "ДТ" or "Газ" win over bare octane
  // numbers, which may merely be an АЗС number ("АЗС № 95, ДТ" → ДТ).
  let candidates = explicit;
  if (candidates.length === 0) {
    const standalone = findStandaloneOctane(text);
    if (standalone) candidates = [standalone];
  }

  let bestGrade: FuelGradeId | null = null;
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (candidate.index < bestIndex) {
      bestGrade = candidate.grade;
      bestIndex = candidate.index;
    }
  }
  return bestGrade;
}

function metadataTexts(source: FuelMetadataSource): string[] {
  const texts: string[] = [];
  if (source.comment) texts.push(source.comment);
  if (source.subcategory) texts.push(source.subcategory);
  for (const item of source.lineItems ?? []) {
    if (typeof item?.name === "string" && item.name) texts.push(item.name);
  }
  return texts;
}

export function parseFuelStationBrand(expense: FuelMetadataSource): FuelStationBrandId | null {
  for (const text of metadataTexts(expense)) {
    const brand = detectFuelStationBrand(text);
    if (brand !== null) return brand;
  }
  return null;
}

export function parseFuelGrade(expense: FuelMetadataSource): FuelGradeId | null {
  for (const text of metadataTexts(expense)) {
    const grade = detectFuelGrade(text);
    if (grade !== null) return grade;
  }
  return null;
}

export interface FuelGroupAggregate<TId extends string = string> {
  id: TId;
  label: string;
  fillCount: number;
  totalLiters: number;
  totalKopecks: number;
  avgPricePerLiterKopecks: number | null;
  priceDeltaKopecks: number | null;
  priceDeltaPercent: number | null;
  avgConsumptionLPer100Km: number | null;
}

export interface FuelStationsAnalytics {
  fuelExpenseCount: number;
  overallAvgPricePerLiterKopecks: number | null;
  byBrand: FuelGroupAggregate<FuelStationBrandId>[];
  byGrade: FuelGroupAggregate<FuelGradeId>[];
}

interface Accumulator {
  fillCount: number;
  totalMilliLiters: number;
  totalKopecks: number;
  pricedKopecks: number;
  pricedMilliLiters: number;
  consumptionSum: number;
  consumptionCount: number;
}

function emptyAccumulator(): Accumulator {
  return {
    fillCount: 0,
    totalMilliLiters: 0,
    totalKopecks: 0,
    pricedKopecks: 0,
    pricedMilliLiters: 0,
    consumptionSum: 0,
    consumptionCount: 0,
  };
}

function litersToMilliLiters(liters: number | null | undefined): number | null {
  if (typeof liters !== "number" || !Number.isFinite(liters) || liters <= 0) return null;
  const milli = Math.round(liters * 1000);
  return milli > 0 ? milli : null;
}

function validOdometer(odometerKm: number | null | undefined): number | null {
  if (typeof odometerKm !== "number" || !Number.isFinite(odometerKm) || odometerKm <= 0) return null;
  return odometerKm;
}

function recordFill(accumulator: Accumulator, amountKopecks: number, milliLiters: number | null) {
  accumulator.fillCount += 1;
  if (Number.isFinite(amountKopecks) && amountKopecks > 0) {
    accumulator.totalKopecks += amountKopecks;
    if (milliLiters !== null) {
      accumulator.pricedKopecks += amountKopecks;
      accumulator.pricedMilliLiters += milliLiters;
    }
  }
  if (milliLiters !== null) {
    accumulator.totalMilliLiters += milliLiters;
  }
}

function weightedPrice(pricedKopecks: number, milliLiters: number): number | null {
  if (pricedKopecks <= 0 || milliLiters <= 0) return null;
  return Math.round((pricedKopecks * 1000) / milliLiters);
}

function buildAggregates<TId extends string>(
  definitions: readonly { id: TId; label: string }[],
  accumulators: Map<TId, Accumulator>,
  overallAverage: number | null,
): FuelGroupAggregate<TId>[] {
  return definitions
    .flatMap(({ id, label }) => {
      const accumulator = accumulators.get(id);
      if (!accumulator) return [];
      const avgPrice = weightedPrice(accumulator.pricedKopecks, accumulator.pricedMilliLiters);
      const delta = avgPrice !== null && overallAverage !== null ? avgPrice - overallAverage : null;
      const deltaPercent = delta !== null && overallAverage !== null && overallAverage > 0
        ? Math.round((delta / overallAverage) * 1000) / 10
        : null;
      const group: FuelGroupAggregate<TId> = {
        id,
        label,
        fillCount: accumulator.fillCount,
        totalLiters: accumulator.totalMilliLiters / 1000,
        totalKopecks: accumulator.totalKopecks,
        avgPricePerLiterKopecks: avgPrice,
        priceDeltaKopecks: delta,
        priceDeltaPercent: deltaPercent,
        avgConsumptionLPer100Km: accumulator.consumptionCount > 0
          ? Math.round((accumulator.consumptionSum / accumulator.consumptionCount) * 10) / 10
          : null,
      };
      return [group];
    })
    .sort((a, b) => b.fillCount - a.fillCount || b.totalKopecks - a.totalKopecks);
}

export function analyzeFuelStations(expenses: readonly Expense[] | null | undefined): FuelStationsAnalytics {
  const fuelExpenses = (expenses ?? []).filter((expense) =>
    expense.category === "fuel" && !expense.isRefund && expense.refundOfExpenseId == null,
  );
  const byBrand = new Map<FuelStationBrandId, Accumulator>();
  const byGrade = new Map<FuelGradeId, Accumulator>();

  let overallPricedKopecks = 0;
  let overallPricedMilliLiters = 0;

  for (const expense of fuelExpenses) {
    const milliLiters = litersToMilliLiters(expense.liters);
    const amount = expense.amountKopecks;
    if (Number.isFinite(amount) && amount > 0) {
      if (milliLiters !== null) {
        overallPricedKopecks += amount;
        overallPricedMilliLiters += milliLiters;
      }
    }
    const brand = parseFuelStationBrand(expense);
    if (brand !== null) {
      let accumulator = byBrand.get(brand);
      if (!accumulator) {
        accumulator = emptyAccumulator();
        byBrand.set(brand, accumulator);
      }
      recordFill(accumulator, amount, milliLiters);
    }
    const grade = parseFuelGrade(expense);
    if (grade !== null) {
      let accumulator = byGrade.get(grade);
      if (!accumulator) {
        accumulator = emptyAccumulator();
        byGrade.set(grade, accumulator);
      }
      recordFill(accumulator, amount, milliLiters);
    }
  }

  const overallAverage = weightedPrice(overallPricedKopecks, overallPricedMilliLiters);

  // Chronological full-tank intervals. The consumption value belongs to the
  // closing fill, which is where the tank is refilled back to full.
  const chronological = [...fuelExpenses].sort((a, b) =>
    a.date.localeCompare(b.date) || a.id - b.id,
  );
  const monthPrecisionFills = fuelExpenses.filter((expense) => expense.datePrecision === "month");
  // Mirrors store.ambiguousFuelFill in server/internal/store/fuel.go.
  function isAmbiguousFill(expense: Expense): boolean {
    if (expense.tankStatus === "unknown" || expense.datePrecision === "month") return true;
    const month = expense.date.slice(0, 7);
    return monthPrecisionFills.some((monthly) =>
      monthly.date.slice(0, 7) === month &&
      (monthly.odometerKm == null ||
        expense.odometerKm == null ||
        monthly.odometerKm >= expense.odometerKm),
    );
  }
  let anchorOdometer: number | null = null;
  let partialMilliLiters = 0;

  for (const expense of chronological) {
    const status = expense.tankStatus ?? (expense.isFullTank ? "full" : "partial");
    if (isAmbiguousFill(expense)) {
      anchorOdometer = null;
      partialMilliLiters = 0;
      continue;
    }
    const isFull = status === "full";
    const milliLiters = litersToMilliLiters(expense.liters);
    const odometer = validOdometer(expense.odometerKm);
    const missed = expense.missedPrevious === true;
    const broken = missed || milliLiters === null;

    if (broken) {
      anchorOdometer = null;
      partialMilliLiters = 0;
    }

    if (!isFull) {
      if (anchorOdometer !== null && milliLiters !== null) {
        partialMilliLiters += milliLiters;
      }
      continue;
    }

    if (anchorOdometer !== null && odometer !== null && milliLiters !== null && odometer > anchorOdometer) {
      const intervalMilliLiters = partialMilliLiters + milliLiters;
      if (intervalMilliLiters > 0) {
        const rawRate = intervalMilliLiters / (10 * (odometer - anchorOdometer));
        const rate = Math.round(rawRate * 10) / 10;
        const brand = parseFuelStationBrand(expense);
        if (brand !== null) {
          const accumulator = byBrand.get(brand);
          if (accumulator) {
            accumulator.consumptionSum += rate;
            accumulator.consumptionCount += 1;
          }
        }
        const grade = parseFuelGrade(expense);
        if (grade !== null) {
          const accumulator = byGrade.get(grade);
          if (accumulator) {
            accumulator.consumptionSum += rate;
            accumulator.consumptionCount += 1;
          }
        }
      }
    }

    // A clean full tank starts the next interval, and a missedPrevious full
    // tank resets the incoming interval yet still anchors the next one.
    anchorOdometer = odometer;
    partialMilliLiters = 0;
  }

  return {
    fuelExpenseCount: fuelExpenses.length,
    overallAvgPricePerLiterKopecks: overallAverage,
    byBrand: buildAggregates(FUEL_STATION_BRANDS, byBrand, overallAverage),
    byGrade: buildAggregates(FUEL_GRADES, byGrade, overallAverage),
  };
}
