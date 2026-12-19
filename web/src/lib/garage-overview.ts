import type {
  GarageCalendarSource,
  GarageCarTcoBenchmark,
  GarageCohortMode,
  GarageIncompleteKind,
  GarageTcoRatioOfSums,
} from "@shared/types";

function roundedRatio(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= 0n) return null;
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const rounded = (abs + denominator / 2n) / denominator;
  return Number(negative ? -rounded : rounded);
}

/**
 * Recomputes Non-Additive Ratio-of-Sums across any selected subset of cars
 * (e.g., G30 vs archived F30), using exact BigInt arithmetic.
 */
export function computeSubsetRatioOfSums(cars: readonly GarageCarTcoBenchmark[]): GarageTcoRatioOfSums {
  let includedCars = 0;
  let carsWithDistance = 0;
  let carsWithMarket = 0;
  let totalDays = 0n;
  let totalDistanceKm = 0n;

  let fixedTotal = 0n;
  let fixedTotalWithMarket = 0n;
  let variableTotal = 0n;
  let total = 0n;
  let totalWithMarket = 0n;

  let variableForKm = 0n;
  let totalForKm = 0n;
  let totalWithMarketForKm = 0n;

  for (const car of cars) {
    if (car.days <= 0) continue;
    includedCars++;
    totalDays += BigInt(car.days);
    fixedTotal += BigInt(car.fixedTotalKopecks);
    fixedTotalWithMarket += BigInt(car.fixedTotalWithMarketKopecks);
    variableTotal += BigInt(car.variableTotalKopecks);
    total += BigInt(car.totalKopecks);
    totalWithMarket += BigInt(car.totalWithMarketKopecks);
    if (car.marketAvailable) carsWithMarket++;
    if (car.distanceKm != null && car.distanceKm > 0) {
      carsWithDistance++;
      totalDistanceKm += BigInt(car.distanceKm);
      variableForKm += BigInt(car.variableTotalKopecks);
      totalForKm += BigInt(car.totalKopecks);
      totalWithMarketForKm += BigInt(car.totalWithMarketKopecks);
    }
  }

  return {
    includedCars,
    carsWithDistance,
    carsWithMarket,
    totalDays: Number(totalDays),
    totalDistanceKm: Number(totalDistanceKm),
    fixedTotalKopecks: Number(fixedTotal),
    fixedTotalWithMarketKopecks: Number(fixedTotalWithMarket),
    fixedPerMonthKopecks: roundedRatio(fixedTotal * 30n, totalDays),
    fixedPerMonthWithMarketKopecks: roundedRatio(fixedTotalWithMarket * 30n, totalDays),
    variableTotalKopecks: Number(variableTotal),
    variablePerKmKopecks: roundedRatio(variableForKm, totalDistanceKm),
    totalKopecks: Number(total),
    totalWithMarketKopecks: Number(totalWithMarket),
    totalPerMonthKopecks: roundedRatio(total * 30n, totalDays),
    totalPerMonthWithMarketKopecks: roundedRatio(totalWithMarket * 30n, totalDays),
    totalPerKmKopecks: roundedRatio(totalForKm, totalDistanceKm),
    totalPerKmWithMarketKopecks: roundedRatio(totalWithMarketForKm, totalDistanceKm),
  };
}

export function computeSharedSparklineMax(cars: readonly GarageCarTcoBenchmark[]): number {
  let maxVal = 0;
  for (const car of cars) {
    for (const pt of car.sparkline) {
      if (pt.cashKopecks > maxVal) maxVal = pt.cashKopecks;
    }
  }
  return maxVal;
}

export function computeNominalSpan(cars: readonly GarageCarTcoBenchmark[]): {
  minYear: number | null;
  maxYear: number | null;
  nominalWarning: boolean;
} {
  let minYear: number | null = null;
  let maxYear: number | null = null;
  for (const car of cars) {
    for (const year of car.ownershipYears) {
      if (minYear === null || year < minYear) minYear = year;
      if (maxYear === null || year > maxYear) maxYear = year;
    }
  }
  return {
    minYear,
    maxYear,
    nominalWarning: minYear !== null && maxYear !== null && maxYear > minYear,
  };
}

export function calendarSourceLabel(source: GarageCalendarSource): string {
  switch (source) {
    case "maintenance":
      return "ТО";
    case "tire_season":
      return "Сезон шин";
    case "tire_wear":
      return "Ресурс шин";
    case "insurance":
      return "Полис";
  }
}

export function incompleteKindLabel(kind: GarageIncompleteKind): string {
  switch (kind) {
    case "unscheduled":
      return "Без темпа пробега";
    case "missing_target":
      return "Нет цели ТО";
    case "calendar_only":
      return "Только по дате";
    case "stale_odometer":
      return "Устаревший одометр";
    case "tire_mileage_missing":
      return "Нет пробега шин";
  }
}

export function cohortModeLabel(mode: GarageCohortMode): string {
  switch (mode) {
    case "all":
      return "Весь период";
    case "equal_days":
      return "Равный срок";
    case "equal_km":
      return "Равный пробег";
    case "month":
      return "Выбранный месяц";
  }
}
