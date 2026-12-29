import assert from "node:assert/strict";
import test from "node:test";
import { simulateTco } from "./tco-simulator.ts";
import { annualTotalWithPlan, interestDuring, ownershipEstimate, parseEstimate, runningDefaults } from "./ownership-comparison.ts";

const current = { valueToday: 2_000_000, resaleValue: 1_500_000, annualRunning: 80_000, annualInsurance: 30_000, fees: 7_000 };

test("insurance is separated from the simulator forecast and an override replaces it", () => {
  const defaults = runningDefaults({ annualTotalKopecks: 110_000, insuranceAnnualKopecks: 30_000, annualTaxKopecks: 0 });
  assert.deepEqual(defaults, { annualRunning: 80_000, annualInsurance: 30_000 });
  const estimate = ownershipEstimate({ ...current, ...defaults, annualInsurance: 15_000 }, 2, 10_000);
  assert.deepEqual(estimate, { running: 160_000, insurance: 30_000, depreciation: 500_000,
    fees: 7_000, interest: 0, total: 697_000, monthly: 29_042, perKm: 34.85 });
});

test("comparison defaults use the tax estimate only when the Documents total is empty", () => {
  const projection = (insuranceKopecks: number) => simulateTco({
    cost: {
      from: "2025-01-01", through: "2025-12-31", days: 365, distanceKm: null,
      fuelWashKopecks: 0, parkingKopecks: 80_000, otherKopecks: 0,
      serviceKopecks: 0, tiresKopecks: 0, insuranceKopecks,
      tireSets: 0, tireMileageMissing: false,
    },
    annualKm: 10_000, annualTaxKopecks: 20_000, fuelPriceDeltaPercent: 0, horizonYears: 2,
  });
  assert.deepEqual(runningDefaults(projection(30_000), false), { annualRunning: 100_000, annualInsurance: 30_000 });
  const recorded = runningDefaults(projection(30_000));
  assert.deepEqual(recorded, { annualRunning: 80_000, annualInsurance: 30_000 });
  assert.equal(ownershipEstimate({ ...current, ...recorded }, 2, 10_000).total, 727_000);
  assert.deepEqual(runningDefaults(projection(0)), { annualRunning: 100_000, annualInsurance: 0 });
});

test("interest stops at payoff or the comparison horizon and excludes principal", () => {
  const loan = { balance: 1_000_000, ratePercent: 12, months: 24 };
  assert.equal(interestDuring({ ...loan, months: 1 }, 3), 10_000);
  assert.equal(interestDuring({ ...loan, ratePercent: 0 }, 3), 0);
  const first = ownershipEstimate({ ...current, loan }, 1, 15_000);
  assert.equal(first.interest, 94_698);
  assert.equal(first.total, ownershipEstimate(current, 1, 15_000).total + first.interest);
  assert.equal(interestDuring(loan, 2), 129_765);
  assert.equal(interestDuring(loan, 2), interestDuring(loan, 3));
  assert.ok(interestDuring(loan, 2) > first.interest);
  assert.ok(interestDuring(loan, 2) < 2 * first.interest);
});

test("resale appreciation is signed and neither purchase price nor trade-in is counted twice", () => {
  const keep = ownershipEstimate(current, 1, 10_000);
  const replace = ownershipEstimate({ ...current, valueToday: 3_000_000, resaleValue: 3_050_000 }, 1, 10_000);
  assert.equal(replace.depreciation, -50_000);
  assert.equal(keep.total - replace.total, 550_000);
});

test("scenario validation distinguishes an explicit zero from missing or malformed estimates", () => {
  assert.equal(parseEstimate("0"), 0);
  assert.equal(parseEstimate("12 345,67"), 1_234_567);
  assert.equal(parseEstimate("1.5"), 150);
  for (const invalid of ["", "-1", "1.456", "1e4", "12345678901", "12 34"]) assert.equal(parseEstimate(invalid), null);
  assert.throws(() => ownershipEstimate({ ...current, annualRunning: -1 }, 1, 12_000), RangeError);
  for (const months of [0, 3.5, 601]) assert.throws(() => interestDuring({ balance: 100, ratePercent: 5, months }, 1), RangeError);
});

test("scenario inputs accept US and German grouped decimals", () => {
  for (const input of ["12,345.67", "12.345,67", "12 345,67", "12\u202f345,67"]) {
    assert.equal(parseEstimate(input), 1_234_567, input);
  }
  for (const input of ["1,234,567.8", "1.234.567,8"]) {
    assert.equal(parseEstimate(input), 123_456_780, input);
  }
  for (const input of ["12,34.67", "12.34,67", "12,345,67", "1,234.567,89", "12,345,678,901.00"]) {
    assert.equal(parseEstimate(input), null, input);
  }
});

test("scheduled service replaces historical work and tires once with and without mileage", () => {
  for (const distanceKm of [null, 10_000]) {
    const input = {
      cost: {
        from: "2025-01-01", through: "2025-12-31", days: 365, distanceKm,
        fuelWashKopecks: 0, parkingKopecks: 80_000, otherKopecks: 0,
        serviceKopecks: 70_000, tiresKopecks: 10_000, insuranceKopecks: 12_000,
        tireSets: 1, tireMileageMissing: false,
      },
      annualKm: 10_000, annualTaxKopecks: 20_000, fuelPriceDeltaPercent: 0, horizonYears: 1 as const,
    };
    assert.equal(annualTotalWithPlan(input, 30_000), 142_000);
    assert.equal(annualTotalWithPlan(input, 0), 112_000);
    assert.equal(annualTotalWithPlan(input), undefined);
    assert.equal(annualTotalWithPlan({ ...input, horizonYears: 2 }, 30_000), undefined);
    assert.equal(simulateTco(input).annualTotalKopecks, 192_000);
  }
});
