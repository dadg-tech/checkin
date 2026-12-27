import { t } from "./i18n.ts";
import type { Expense, ExpenseCategory, FuelStats } from "@shared/types";
import { formatKopecks, formatLiters } from "./money.ts";

export type ExpenseAnomalyKind = "amount_spike" | "liters_over_tank" | "possible_duplicate";

export interface ExpenseAnomalyWarning {
  kind: ExpenseAnomalyKind;
  title: string;
  detail: string;
}

export interface DetectExpenseAnomaliesInput {
  category: ExpenseCategory;
  amountKopecks: number;
  date: string;
  liters?: number | null;
  tankVolumeLiters?: number | null;
  recentExpenses?: readonly Expense[] | null;
  editingExpenseId?: number | null;
}

export interface FuelRefuelInsightInput {
  liters?: number | null;
  odometerKm?: number | null;
  isFullTank?: boolean;
  missedPrevious?: boolean;
  date?: string;
  fuelStats?: FuelStats | null;
  recentExpenses?: readonly Expense[] | null;
  editingExpenseId?: number | null;
  lastFullTankOdometerKm?: number | null;
  tankVolumeLiters?: number | null;
}

export interface FuelRefuelInsight {
  estimatedRangeKm: number | null;
  filledRangeKm: number | null;
  effectiveConsumption: number | null;
  anomalyPercent: number | null;
}

function isPositive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isRealExpense(expense: Expense): boolean {
  return !expense.isRefund && !expense.refundOfExpenseId && expense.amountKopecks > 0;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function detectExpenseAnomalies({
  category,
  amountKopecks,
  date,
  liters,
  tankVolumeLiters,
  recentExpenses,
  editingExpenseId,
}: DetectExpenseAnomaliesInput): ExpenseAnomalyWarning[] {
  const warnings: ExpenseAnomalyWarning[] = [];
  const history = (recentExpenses ?? []).filter((expense) => isRealExpense(expense) && expense.id !== editingExpenseId);

  if (isPositive(amountKopecks)) {
    const categoryAmounts = history
      .filter((expense) => expense.category === category)
      .map((expense) => expense.amountKopecks);
    if (categoryAmounts.length >= 3) {
      const categoryMedian = median(categoryAmounts);
      if (categoryMedian > 0 && amountKopecks > categoryMedian * 2) {
        warnings.push({
          kind: "amount_spike",
          title: t("expense-anomaly-guard.amountHigherThanUsualDidYouAddAn"),
          detail: `${t("expense-anomaly-guard.youEntered")} ${formatKopecks(amountKopecks)}, ${t("expense-anomaly-guard.categoryMedian")} — ${formatKopecks(Math.round(categoryMedian))}`,
        });
      }
    }
  }

  if (
    category === "fuel"
    && isPositive(liters)
    && isPositive(tankVolumeLiters)
    && liters > tankVolumeLiters
  ) {
    warnings.push({
      kind: "liters_over_tank",
      title: t("expense-anomaly-guard.volumeExceedsTankCapacityDidYouAddAn"),
      detail: `${t("expense-anomaly-guard.youEntered2")} ${formatLiters(liters)} ${t("expense-anomaly-guard.forATankCapacityOf")} ${formatLiters(tankVolumeLiters)}`,
    });
  }

  if (isPositive(amountKopecks)) {
    const duplicate = history.some((expense) =>
      expense.date === date
      && expense.category === category
      && expense.amountKopecks === amountKopecks
    );
    if (duplicate) {
      warnings.push({
        kind: "possible_duplicate",
        title: t("expense-anomaly-guard.possibleDuplicate"),
        detail: `${t("expense-anomaly-guard.on")} ${date} ${t("expense-anomaly-guard.thereIsAlreadyAMatchingExpenseOf")} ${formatKopecks(amountKopecks)}`,
      });
    }
  }

  return warnings;
}

interface FuelInterval {
  startKm: number | null;
  liters: number;
}

function resetFuelInterval(interval: FuelInterval) {
  interval.startKm = null;
  interval.liters = 0;
}

// Mirrors store.fuelInterval.add in server/internal/store/fuel.go.
function addFuelFill(
  interval: FuelInterval,
  fill: { km: number | null; liters: number | null; full: boolean; missed: boolean; unknown: boolean },
) {
  if (fill.unknown) {
    resetFuelInterval(interval);
    return;
  }
  if (fill.missed || fill.liters === null) {
    resetFuelInterval(interval);
  }
  if (!fill.full) {
    if (interval.startKm !== null && fill.liters !== null) {
      interval.liters += fill.liters;
    }
    return;
  }
  interval.startKm = fill.km;
  interval.liters = 0;
}

export function computeFuelRefuelInsight({
  liters,
  odometerKm,
  isFullTank = false,
  missedPrevious = false,
  date,
  fuelStats,
  recentExpenses,
  editingExpenseId,
  lastFullTankOdometerKm,
  tankVolumeLiters,
}: FuelRefuelInsightInput): FuelRefuelInsight {
  const canMeasure = isFullTank && !missedPrevious && isPositive(liters) && isPositive(odometerKm);
  let intervalStartKm: number | null = null;
  let accumulatedLiters = 0;
  if (canMeasure && recentExpenses != null) {
    const interval: FuelInterval = { startKm: null, liters: 0 };
    const fills = recentExpenses
      .filter((expense) =>
        expense.category === "fuel"
        && !expense.isRefund
        && !expense.refundOfExpenseId
        && expense.id !== editingExpenseId
        && (
          date === undefined
          || expense.date < date
          || (expense.date === date && (editingExpenseId == null || expense.id < editingExpenseId))
        )
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    for (const fill of fills) {
      addFuelFill(interval, {
        km: fill.odometerKm,
        liters: fill.liters,
        full: fill.isFullTank,
        missed: fill.missedPrevious,
        unknown: fill.tankStatus === "unknown" || fill.datePrecision === "month",
      });
    }
    intervalStartKm = interval.startKm;
    accumulatedLiters = interval.liters;
  } else if (isPositive(lastFullTankOdometerKm)) {
    intervalStartKm = lastFullTankOdometerKm;
  }

  let liveRate: number | null = null;
  if (canMeasure && intervalStartKm !== null && odometerKm > intervalStartKm) {
    liveRate = Math.round(((accumulatedLiters + liters) / (odometerKm - intervalStartKm)) * 1000) / 10;
    if (!isPositive(liveRate)) liveRate = null;
  }

  const effectiveConsumption = liveRate ?? fuelStats?.avgLitersPer100Km ?? null;
  const rate = isPositive(liveRate)
    ? liveRate
    : isPositive(fuelStats?.avgLitersPer100Km)
      ? fuelStats.avgLitersPer100Km
      : isPositive(fuelStats?.baseline90dLitersPer100Km)
        ? fuelStats.baseline90dLitersPer100Km
        : null;

  const estimatedRangeKm = isPositive(tankVolumeLiters) && isPositive(rate)
    ? Math.round((tankVolumeLiters / rate) * 100)
    : null;
  const filledRangeKm = !isPositive(tankVolumeLiters) && isPositive(liters) && isPositive(rate)
    ? Math.round((liters / rate) * 100)
    : null;

  let anomalyPercent: number | null = null;
  const baseline = fuelStats?.baseline90dLitersPer100Km;
  if (effectiveConsumption != null && isPositive(baseline) && isPositive(effectiveConsumption)) {
    // Compare in tenths so the exact +15% boundary matches the server without float drift.
    if (Math.round(effectiveConsumption * 10) * 100 > Math.round(baseline * 10) * 115) {
      anomalyPercent = Math.round(((effectiveConsumption - baseline) / baseline) * 100);
    }
  }
  if (anomalyPercent === null && liveRate === null) {
    const serverAnomaly = fuelStats?.consumptionAnomalyPercent;
    if (typeof serverAnomaly === "number" && Number.isFinite(serverAnomaly)) {
      anomalyPercent = serverAnomaly;
    }
  }

  return { estimatedRangeKm, filledRangeKm, effectiveConsumption, anomalyPercent };
}
