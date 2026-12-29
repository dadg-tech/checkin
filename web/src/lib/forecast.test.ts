import assert from "node:assert/strict";
import test from "node:test";
import type { MaintenanceItem, OdometerReading } from "@shared/types";
import fixture from "../../../shared/forecast.fixture.json" with { type: "json" };
import { buildForecast, buildSpendingBudget, projectRecurringPayments, reviewForecastOverlap, type BudgetPaymentTemplate } from "./forecast.ts";

function plan(fields: Partial<MaintenanceItem>): MaintenanceItem {
  return {
    id: 1, title: "Замена масла", kind: "service", notes: "",
    intervalMonths: null, intervalKm: null, lastDoneDate: null, lastDoneOdometerKm: null,
    dueDate: null, dueOdometerKm: null, remindDaysBefore: 14, remindKmBefore: 1000, status: "ok",
    daysRemaining: null, kmRemaining: null, estimatedDueDate: null, createdAt: "", updatedAt: "",
    ...fields,
  };
}

function reading(recordedDate: string, odometerKm: number): OdometerReading {
  return { id: 1, recordedDate, odometerKm, source: "manual", createdAt: "", expenseId: null, serviceLogId: null };
}

test("agrees with the monthly summary and Telegram reserve across a leap month", () => {
  const { asOf, ...expected } = fixture.expected;
  const readings = fixture.readings.map(r => reading(r.recordedDate, r.odometerKm));
  assert.deepEqual(buildForecast(fixture.items.map(plan), readings, asOf, 3), expected);
});

test("predicts from planned or last paid prices and leaves unknown prices visible", () => {
  const forecast = buildForecast([
    plan({ dueDate: "2027-01-03", expectedAmountKopecks: 0, lastAmountKopecks: 5000 }),
    plan({ id: 2, kind: "document", dueDate: "2026-12-29", expectedAmountKopecks: null, lastAmountKopecks: 11501 }),
    plan({ id: 3, dueDate: "2027-02-28" }),
    plan({ id: 4, dueDate: "2027-03-01", expectedAmountKopecks: 600 }),
  ], [], "2026-12-01", 3);
  assert.equal(forecast.until, "2027-02-28");
  assert.deepEqual(forecast.entries.map(e => [e.itemId, e.source, e.amountKopecks]), [
    [2, "history", 11501], [1, "plan", 0], [3, "unknown", null],
  ]);
  assert.equal(forecast.totalKopecks, 11501);
  assert.equal(forecast.monthlyReserveKopecks, 3834);
  assert.equal(forecast.unknownCount, 1);
  assert.equal(forecast.incomplete, true);
});

test("counts an overdue job once and resets the interval from today, clamping month ends", () => {
  const forecast = buildForecast([
    plan({ dueDate: "2022-01-01", intervalMonths: 1, expectedAmountKopecks: 100, status: "overdue" }),
  ], [], "2028-01-31", 3);
  assert.deepEqual(forecast.entries.map(e => [e.date, e.reason]), [
    ["2028-01-31", "overdue"], ["2028-02-29", "date"], ["2028-03-29", "date"], ["2028-04-29", "date"],
  ]);
  assert.equal(forecast.totalKopecks, 400);
  assert.equal(forecast.incomplete, false);
});

test("uses the earlier deadline, then restarts both intervals from that date", () => {
  const forecast = buildForecast([
    plan({ dueDate: "2027-05-01", dueOdometerKm: 2180, intervalMonths: 2, intervalKm: 3000, expectedAmountKopecks: 12007 }),
  ], [
    reading("2027-01-01", 2000), reading("2026-12-01", 977), reading("2026-12-01", 1070),
    reading("2026-09-01", 50),
  ], "2027-01-01", 6);
  assert.deepEqual(forecast.entries.map(e => [e.date, e.reason]), [
    ["2027-01-07", "mileage"], ["2027-03-07", "date"], ["2027-05-07", "date"],
  ]);
  assert.equal(forecast.totalKopecks, 36021);
  assert.equal(forecast.monthlyReserveKopecks, 6004);
});

test("uses server projection for the first visit and 90-day growth with ceiling for repeats", () => {
  const forecast = buildForecast([
    plan({ estimatedDueDate: "2027-01-05", kmRemaining: 150, intervalKm: 1000 }),
  ], [reading("2027-01-01", 2000), reading("2026-12-01", 1070)], "2027-01-01", 3);
  assert.deepEqual(forecast.entries.map(e => e.date), ["2027-01-05", "2027-02-08", "2027-03-14"]);
});

test("without a usable rate, keep calendar deadlines and flag missing mileage estimates", () => {
  for (const readings of [
    [],
    [reading("2026-08-01", 500), reading("2027-01-01", 800)],
    [reading("2027-01-01", 500), reading("2027-01-01", 800)],
    [reading("2026-12-01", 500), reading("2027-01-01", 500)],
    [reading("2026-12-01", 500), reading("2027-01-01", 800), reading("2027-01-02", 850)],
  ]) {
    const forecast = buildForecast([
      plan({ kmRemaining: 100 }),
      plan({ id: 2, title: "Ремень", kmRemaining: 200, dueDate: "2027-01-15", expectedAmountKopecks: 1000 }),
    ], readings, "2027-01-01", 12);
    assert.deepEqual(forecast.unscheduled, ["Замена масла"]);
    assert.deepEqual(forecast.calendarOnly, ["Ремень"]);
    assert.equal(forecast.incomplete, true);
    assert.equal(forecast.totalKopecks, 1000);
  }
});

test("reached mileage targets need no rate and distant mileage dates cannot overflow", () => {
  const forecast = buildForecast([
    plan({ kmRemaining: -10, dueDate: "2028-01-01" }),
    plan({ id: 2, kmRemaining: 0 }),
    plan({ id: 3, kmRemaining: 9_999_900 }),
  ], [reading("2026-10-04", 5), reading("2027-01-01", 6)], "2027-01-01", 12);
  assert.deepEqual(forecast.entries.map(e => [e.date, e.reason]), [
    ["2027-01-01", "overdue"], ["2027-01-01", "mileage"],
  ]);
  assert.deepEqual(forecast.unscheduled, []);
});

test("flag edited recurring plans without a first deadline separately from completed one-offs", () => {
  const completed = plan({ id: 3, title: "Разовый осмотр", lastDoneDate: "2026-12-01" });
  const forecast = buildForecast([
    plan({ intervalMonths: 1, expectedAmountKopecks: 7000 }),
    plan({ id: 2, title: "Свечи", intervalKm: 5000, lastDoneOdometerKm: 1000 }),
    completed,
  ], [reading("2026-12-01", 1000), reading("2027-01-01", 2000)], "2027-01-01", 3);
  assert.deepEqual(forecast.entries, []);
  assert.deepEqual(forecast.missingTarget, ["Замена масла", "Свечи"]);
  assert.deepEqual(forecast.unscheduled, []);
  assert.equal(forecast.totalKopecks, 0);
  assert.equal(forecast.incomplete, true);
  assert.equal(buildForecast([completed], [], "2027-01-01", 3).incomplete, false);
});

test("annual budget anchors 12 periods to the starting day and includes scheduled bills exactly once", () => {
  const today = "2028-01-31";
  const forecast = buildForecast([
    plan({ dueDate: "2028-02-28", expectedAmountKopecks: 1 }),
    plan({ id: 2, dueDate: "2028-02-29", expectedAmountKopecks: 100 }),
    plan({ id: 3, dueDate: "2028-03-30" }),
    plan({ id: 4, dueDate: "2029-01-30", kind: "document", expectedAmountKopecks: 500 }),
    plan({ id: 5, dueDate: "2029-01-31", expectedAmountKopecks: 2000 }),
  ], [], today, 12);
  const budget = buildSpendingBudget({ today, plan: forecast, months: 12, runningKopecks: 1000, templates: [] });
  assert.equal(budget.periods.length, 12);
  assert.deepEqual(budget.periods.slice(0, 2).map(({ from, until, totalKopecks, unknownCount }) => ({ from, until, totalKopecks, unknownCount })), [
    { from: today, until: "2028-02-28", totalKopecks: 1001, unknownCount: 0 },
    { from: "2028-02-29", until: "2028-03-30", totalKopecks: 1100, unknownCount: 1 },
  ]);
  assert.equal(budget.periods.at(-1)?.totalKopecks, 1500);
  assert.equal(budget.totalKopecks, 12601);
  assert.equal(budget.monthlyReserveKopecks, 1051);
  assert.equal(budget.lowerKopecks, 11401);
  assert.equal(budget.higherKopecks, 13801);
  assert.equal(buildSpendingBudget({ today, plan: forecast, months: 12, runningKopecks: 0, templates: [] }).totalKopecks, forecast.totalKopecks);
});

test("recurring projection starts with the outstanding or postponed date and preserves the original calendar", () => {
  const template: BudgetPaymentTemplate = {
    id: 7, name: "Parking", amountKopecks: 1500, recurrenceKind: "monthly",
    recurrenceDay: 31, nextDueDate: "2028-03-02",
  };
  const today = "2028-02-01";
  assert.deepEqual(projectRecurringPayments([template], today, 3).map(({ key, dueDate }) => [key, dueDate]), [
    ["recurring:7:2028-03-02", "2028-03-02"],
    ["recurring:7:2028-03-31", "2028-03-31"],
    ["recurring:7:2028-04-30", "2028-04-30"],
  ]);
  // A confirmed occurrence advances nextDueDate and never returns as a forecast expense.
  assert.deepEqual(projectRecurringPayments([{ ...template, nextDueDate: "2028-03-31" }], today, 3)
    .map(entry => entry.date), ["2028-03-31", "2028-04-30"]);
  assert.deepEqual(projectRecurringPayments([{
    ...template, recurrenceKind: "quarterly", nextDueDate: "2028-01-31",
  }], today, 3).map(entry => [entry.dueDate, entry.date]), [
    ["2028-01-31", today], ["2028-04-30", "2028-04-30"],
  ]);
});

test("the reserve cutoff is a calendar boundary rather than 90 days", () => {
  const template: BudgetPaymentTemplate = {
    id: 2, name: "Policy", amountKopecks: 8000, recurrenceKind: "yearly",
    recurrenceDay: 30, recurrenceMonth: 8, nextDueDate: "2028-08-30",
  };
  // May 31 to August 31 is 92 days.
  assert.equal(projectRecurringPayments([template], "2028-05-31", 3).length, 1);
  assert.equal(projectRecurringPayments([{ ...template, nextDueDate: "2028-08-31", recurrenceDay: 31 }], "2028-05-31", 3).length, 0);
});

test("budget distinguishes known and unknown costs and varies the running component only", () => {
  const today = "2028-01-31";
  const planForecast = buildForecast([plan({ dueDate: "2028-02-01", expectedAmountKopecks: 900 })], [], today, 3);
  const budget = buildSpendingBudget({
    today, months: 3, plan: planForecast, runningKopecks: 1000, variationPercent: 25,
    templates: [
      { id: 1, name: "Parking", amountKopecks: 100, recurrenceKind: "monthly", recurrenceDay: 1, nextDueDate: "2028-02-01" },
      { id: 2, name: "Policy", amountKopecks: null, recurrenceKind: "yearly", recurrenceDay: 1, recurrenceMonth: 4, nextDueDate: "2028-04-01" },
    ],
    seasonal: { springKopecks: 400, autumnKopecks: 800 },
  });
  assert.equal(budget.totalKopecks, 4600);
  assert.equal(budget.monthlyReserveKopecks, 1534);
  assert.equal(budget.lowerKopecks, 3850);
  assert.equal(budget.higherKopecks, 5350);
  assert.equal(budget.unknownCount, 1);
  assert.equal(budget.incomplete, true);
  assert.deepEqual(budget.periods.map(period => period.totalKopecks), [2000, 1100, 1500]);
});


test("budget flags a possible overlap until the user chooses to count once or count both", () => {
  const today = "2028-01-01";
  const forecast = buildForecast([plan({ title: "Car insurance", dueDate: "2028-02-01", expectedAmountKopecks: 50_000 })], [], today, 3);
  const templates: BudgetPaymentTemplate[] = [{
    id: 1, name: "Car  insurance", amountKopecks: 50_000, recurrenceKind: "yearly", recurrenceDay: 1, recurrenceMonth: 2, nextDueDate: "2028-02-01",
  }];
  const input = { today, months: 3 as const, plan: forecast, runningKopecks: 300, templates };
  const budget = buildSpendingBudget(input);
  assert.equal(budget.totalKopecks, 50_900);
  assert.equal(budget.incomplete, true);
  const [overlap] = reviewForecastOverlap(forecast.entries, budget.recurring);
  assert.equal(overlap?.recurringKey, "recurring:1:2028-02-01");
  const overlapResolutions = { [overlap!.recurringKey]: "once" } as const;
  const once = buildSpendingBudget({ ...input, overlapResolutions });
  assert.equal(once.totalKopecks, budget.totalKopecks);
  assert.equal(once.incomplete, false);
  assert.equal(buildSpendingBudget({ ...input, overlapResolutions, runningIncomplete: true }).incomplete, true);
  const separate = buildSpendingBudget({ ...input, overlapResolutions: { [overlap!.recurringKey]: "both" } });
  assert.equal(separate.totalKopecks, 100_900);
  assert.equal(separate.incomplete, false);
});

test("one planned occurrence cannot cover two independent recurring payments", () => {
  const today = "2028-01-01";
  const forecast = buildForecast([plan({ title: "Policy", dueDate: "2028-02-01", expectedAmountKopecks: 50_000 })], [], today, 3);
  const templates: BudgetPaymentTemplate[] = [1, 2].map(id => ({
    id, name: "Policy", amountKopecks: 50_000, recurrenceKind: "yearly", recurrenceDay: 1, recurrenceMonth: 2, nextDueDate: "2028-02-01",
  }));
  const input = { today, months: 3 as const, plan: forecast, runningKopecks: 0, templates };
  const [first, second] = projectRecurringPayments(templates, today, 3);
  const budget = buildSpendingBudget({ ...input, overlapResolutions: { [first!.key]: "once", [second!.key]: "once" } });
  assert.equal(budget.totalKopecks, 100_000);
  assert.equal(budget.incomplete, false);
  assert.deepEqual(budget.overlaps.map(overlap => overlap.recurringKey), [first!.key]);
  const chooseSecond = buildSpendingBudget({ ...input, overlapResolutions: { [first!.key]: "both", [second!.key]: "once" } });
  assert.equal(chooseSecond.totalKopecks, 100_000);
  assert.equal(chooseSecond.incomplete, false);
});
