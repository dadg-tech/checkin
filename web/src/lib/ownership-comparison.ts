import type { ForecastResult, MaintenanceItem } from "@shared/types";
import { simulateTco, type TcoHorizonYears, type TcoSimulationInput, type TcoSimulationResult } from "./tco-simulator.ts";

export function plannedServiceCost(forecast: ForecastResult | undefined, items: MaintenanceItem[] | undefined) {
  if (!forecast || forecast.incomplete || !items) return undefined;
  const serviceIds = new Set(items.filter(item => item.kind === "service").map(item => item.id));
  const entries = forecast.entries.filter(entry => serviceIds.has(entry.itemId));
  return entries.length ? entries.reduce((sum, entry) => sum + (entry.amountKopecks ?? 0), 0) : undefined;
}

// Recalculate the baseline to remove service and tires even when the mileage is unknown
// and those costs were annualized instead of being projected per kilometer.
export function annualTotalWithPlan(input: TcoSimulationInput, serviceKopecks?: number) {
  if (input.horizonYears !== 1 || serviceKopecks == null) return undefined;
  const cost = { ...input.cost, serviceKopecks: 0, tiresKopecks: 0 };
  return simulateTco({ ...input, cost }).annualTotalKopecks + serviceKopecks;
}

export interface Loan {
  balance: number;
  ratePercent: number;
  months: number;
}

export interface VehicleEstimate {
  valueToday: number;
  resaleValue: number;
  annualRunning: number;
  annualInsurance: number;
  fees: number;
  loan?: Loan;
}

// Monetary inputs and outputs use the ledger's minor units. Interest is
// rounded at each monthly payment. The final instalment clears any residue.
export function interestDuring(loan: Loan, years: TcoHorizonYears): number {
  const { balance, ratePercent, months } = loan;
  if (!Number.isSafeInteger(balance) || balance < 0 || !Number.isInteger(months) || months < 1 || months > 600 ||
      !Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) throw new RangeError("Invalid loan");
  if (!ratePercent || !balance) return 0;
  const rate = ratePercent / 1200;
  const payment = Math.round(balance * rate / -Math.expm1(-months * Math.log1p(rate)));
  let remaining = balance;
  let total = 0;
  for (let month = 1; month <= Math.min(months, years * 12); month++) {
    const interest = Math.round(remaining * rate);
    total += interest;
    remaining = Math.max(0, remaining - Math.max(0, payment - interest));
  }
  return total;
}

export function runningDefaults(result: Pick<TcoSimulationResult,
  "annualTotalKopecks" | "insuranceAnnualKopecks" | "annualTaxKopecks">, taxInDocuments = true) {
  const annualInsurance = result.insuranceAnnualKopecks;
  // The Documents total can already include vehicle tax. Use the estimate
  // as a fallback because the ledger summary cannot separate those entries.
  const estimatedTaxOverlap = taxInDocuments && annualInsurance > 0 ? result.annualTaxKopecks : 0;
  return {
    annualRunning: result.annualTotalKopecks - annualInsurance - estimatedTaxOverlap,
    annualInsurance,
  };
}

export function ownershipEstimate(input: VehicleEstimate, years: TcoHorizonYears, annualKm: number) {
  const { valueToday, resaleValue, annualRunning, annualInsurance, fees, loan } = input;
  if (![valueToday, resaleValue, annualRunning, annualInsurance, fees].every(n => Number.isSafeInteger(n) && n >= 0) ||
      ![1, 2, 3].includes(years) || !Number.isFinite(annualKm) || annualKm <= 0) throw new RangeError("Invalid scenario");
  const depreciation = valueToday - resaleValue;
  const running = annualRunning * years;
  const insurance = annualInsurance * years;
  const interest = loan ? interestDuring(loan, years) : 0;
  // The principal buys the asset whose loss of value we already count.
  const total = depreciation + running + insurance + interest + fees;
  if (![running, insurance, interest, total].every(Number.isSafeInteger)) throw new RangeError("Invalid amount");
  return { depreciation, running, insurance, interest, fees, total,
    monthly: Math.round(total / (years * 12)), perKm: total / (annualKm * years) };
}

export function parseEstimate(value: string): number | null {
  const trimmed = value.trim();
  const ungroupedOrSpaceGrouped = /^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d{1,2})?$/u;
  const commaGrouped = /^\d{1,3}(?:,\d{3})+\.\d{1,2}$/u;
  const dotGrouped = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/u;
  if (![ungroupedOrSpaceGrouped, commaGrouped, dotGrouped].some(pattern => pattern.test(trimmed))) return null;

  const decimal = /[.,](\d{1,2})$/u.exec(trimmed);
  const whole = trimmed.slice(0, decimal?.index ?? trimmed.length).replace(/[.,\s]/gu, "");
  const fraction = decimal?.[1] ?? "";
  if (whole.length > 10) return null;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
