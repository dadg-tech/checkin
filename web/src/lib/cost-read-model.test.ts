import assert from "node:assert/strict";
import test from "node:test";
import type {
  ForecastResult,
  MaintenanceItem,
  MarketWatch,
  OwnershipCost,
} from "@shared/types";
import { buildCostReadModel } from "./cost-read-model.ts";

const cost: OwnershipCost = {
  from: "2024-02-01", through: "2024-02-29", days: 29, distanceKm: 200,
  fuelWashKopecks: 40_000, parkingKopecks: 0, serviceKopecks: 150_000, tiresKopecks: 50_000, insuranceKopecks: 65_000,
  otherKopecks: 5_100, tireSets: 1, tireMileageMissing: false,
};

const watch: MarketWatch = {
  model: { id: "kia/rio", make: "Kia", name: "Rio" }, year: 2018,
  sourceUrl: "", updatedAt: "", stale: false,
  months: [
    { month: "2023-12", priceKopecks: 131_000_000, listingCount: 30 },
    { month: "2024-01", priceKopecks: 130_000_000, listingCount: 35 },
    { month: "2024-02", priceKopecks: 129_000_000, listingCount: 60 },
  ],
};

function plan(fields: Partial<MaintenanceItem>): MaintenanceItem {
  return {
    id: 1, title: "Замена масла", kind: "service", notes: "",
    intervalMonths: null, intervalKm: null, lastDoneDate: null, lastDoneOdometerKm: null,
    dueDate: null, dueOdometerKm: null, remindDaysBefore: 14, remindKmBefore: 1000, status: "ok",
    daysRemaining: null, kmRemaining: null, estimatedDueDate: null, createdAt: "", updatedAt: "",
    ...fields,
  };
}

const serverForecast: ForecastResult = {
  until: "2027-03-31",
  entries: [{
    itemId: 99, title: "Серверный прогноз", date: "2027-02-10",
    amountKopecks: 123_456, source: "plan", reason: "date",
  }],
  totalKopecks: 123_456,
  monthlyReserveKopecks: 41_152,
  unknownCount: 0,
  missingTarget: [],
  unscheduled: [],
  calendarOnly: [],
  incomplete: false,
};

function model(overrides: Partial<Parameters<typeof buildCostReadModel>[0]> = {}) {
  return buildCostReadModel({
    cost: undefined,
    watch: null,
    includeMarket: false,
    currentMonth: "2027-01",
    serverForecast: undefined,
    items: undefined,
    readings: undefined,
    today: "2027-01-01",
    months: 3,
    ...overrides,
  });
}

test("realized TCO separates from reserve and is null without an ownership cost", () => {
  const empty = model({ serverForecast });
  assert.equal(empty.realized, null);
  assert.equal(empty.reserve.totalKopecks, 123_456);

  const realized = model({ cost, watch, currentMonth: "2024-02" }).realized;
  assert.ok(realized);
  assert.equal(realized.totalKopecks, 310_100);
  assert.equal(realized.perKmKopecks, 1_551);
  assert.equal(realized.perDayKopecks, 10_693);
  assert.equal(realized.maintenanceKopecks, 265_000);
  assert.equal(realized.fuelWashKopecks, 40_000);
  assert.equal(realized.otherKopecks, 5_100);
  assert.equal(realized.serviceKopecks, 150_000);
  assert.equal(realized.insuranceKopecks, 65_000);
  assert.equal(realized.tiresKopecks, 50_000);
  assert.equal(realized.tireSets, 1);
  assert.equal(realized.tireMileageMissing, false);
  assert.equal(realized.from, "2024-02-01");
  assert.equal(realized.through, "2024-02-29");
  assert.equal(realized.days, 29);
  assert.equal(realized.distanceKm, 200);
});

test("depreciation is opt-in and carries the market change without touching reserve", () => {
  const excluded = model({ cost, watch, currentMonth: "2024-02", includeMarket: false });
  assert.deepEqual(excluded.realized?.depreciation, {
    available: true,
    included: false,
    changeKopecks: 1_000_000,
    fromMonth: "2024-01",
    toMonth: "2024-02",
  });
  assert.equal(excluded.realized?.totalKopecks, 310_100);

  const included = model({ cost, watch, currentMonth: "2024-02", includeMarket: true });
  assert.equal(included.realized?.depreciation.included, true);
  assert.equal(included.realized?.totalKopecks, 1_310_100);
  assert.equal(included.realized?.perKmKopecks, 6_551);
  assert.equal(included.realized?.maintenanceKopecks, 265_000);
  assert.equal(included.reserve.totalKopecks, 0);

  const unavailable = model({ cost, watch: { ...watch, stale: true }, currentMonth: "2024-02", includeMarket: true });
  assert.deepEqual(unavailable.realized?.depreciation, {
    available: false,
    included: false,
    changeKopecks: 0,
  });
  assert.equal(unavailable.realized?.totalKopecks, 310_100);
});

test("realized TCO preserves tire wear gaps and missing distance", () => {
  const noDistance = model({
    cost: { ...cost, distanceKm: null, tireSets: 2, tireMileageMissing: true, tiresKopecks: 0 },
    currentMonth: "2024-02",
  }).realized;
  assert.ok(noDistance);
  assert.equal(noDistance.distanceKm, null);
  assert.equal(noDistance.perKmKopecks, null);
  assert.equal(noDistance.tireSets, 2);
  assert.equal(noDistance.tireMileageMissing, true);
  assert.equal(noDistance.tiresKopecks, 0);
  assert.equal(noDistance.maintenanceKopecks, 215_000);
});

test("3-month reserve reuses the server forecast until live plan data loads", () => {
  const serverOnly = model({ months: 3, serverForecast });
  assert.equal(serverOnly.reserve.hasData, true);
  assert.equal(serverOnly.reserve.months, 3);
  assert.equal(serverOnly.reserve.until, "2027-03-31");
  assert.equal(serverOnly.reserve.totalKopecks, 123_456);
  assert.equal(serverOnly.reserve.monthlyReserveKopecks, 41_152);
  assert.deepEqual(serverOnly.reserve.entries.map(e => e.title), ["Серверный прогноз"]);
  assert.deepEqual(serverOnly.reserve.groups.map(g => [g.month, g.totalKopecks, g.pricedCount, g.unknownCount]), [
    ["2027-02", 123_456, 1, 0],
  ]);

  const items = [plan({ dueDate: "2027-02-01", expectedAmountKopecks: 300_000 })];
  const live = model({ months: 3, serverForecast, items, readings: [] });
  assert.equal(live.reserve.hasData, true);
  assert.equal(live.reserve.totalKopecks, 300_000);
  assert.equal(live.reserve.monthlyReserveKopecks, 100_000);
  assert.deepEqual(live.reserve.entries.map(e => e.title), ["Замена масла"]);
  assert.equal(live.reserve.entries.some(e => e.title === "Серверный прогноз"), false);
});

test("live reserve preserves server estimated obligations instead of dropping them", () => {
  const taxEntry = {
    itemId: 0, title: "Транспортный налог за 2026 год (оценка)", date: "2027-02-15",
    amountKopecks: 600_000, source: "estimated" as const, reason: "estimated" as const,
  };
  const withTax: ForecastResult = {
    ...serverForecast,
    entries: [...serverForecast.entries, taxEntry],
    totalKopecks: 723_456,
    monthlyReserveKopecks: 241_152,
  };
  const items = [plan({ dueDate: "2027-02-01", expectedAmountKopecks: 300_000 })];
  const live = model({ months: 3, serverForecast: withTax, items, readings: [] });
  assert.deepEqual(live.reserve.entries.map(e => e.title), ["Замена масла", taxEntry.title]);
  assert.equal(live.reserve.totalKopecks, 900_000);
  assert.equal(live.reserve.monthlyReserveKopecks, 300_000);
  assert.equal(live.reserve.entries[1]?.source, "estimated");

  const six = model({ months: 6, serverForecast: withTax, items, readings: [] });
  assert.deepEqual(six.reserve.entries.map(e => e.title), ["Замена масла", taxEntry.title]);
  assert.equal(six.reserve.totalKopecks, 900_000);
  assert.equal(six.reserve.monthlyReserveKopecks, 150_000);
});

test("12-month reserve includes annual estimated obligations beyond the server 3-month window", () => {
  const taxEntry = {
    key: "transport_tax:2027-12-01", kind: "transport_tax",
    title: "Транспортный налог за 2026 год (оценка)", date: "2027-12-01",
    amountKopecks: 920_000, source: "estimated", reason: "estimated",
  };
  const serverWithAnnual: ForecastResult = {
    ...serverForecast,
    until: "2027-03-31",
    estimatedObligations: [taxEntry],
  };
  const items = [plan({ dueDate: "2027-02-01", expectedAmountKopecks: 300_000 })];

  const three = model({ today: "2027-01-01", months: 3, serverForecast: serverWithAnnual, items, readings: [] });
  assert.deepEqual(three.reserve.entries.map(e => e.title), ["Замена масла"]);
  assert.equal(three.reserve.totalKopecks, 300_000);
  assert.equal(three.reserve.entries.some(e => e.source === "estimated"), false);

  const twelve = model({ today: "2027-01-01", months: 12, serverForecast: serverWithAnnual, items, readings: [] });
  assert.deepEqual(twelve.reserve.entries.map(e => e.title), ["Замена масла", taxEntry.title]);
  assert.deepEqual(twelve.reserve.entries.map(e => e.date), ["2027-02-01", "2027-12-01"]);
  assert.equal(twelve.reserve.entries[1]?.source, "estimated");
  assert.equal(twelve.reserve.totalKopecks, 1_220_000);
  assert.equal(twelve.reserve.monthlyReserveKopecks, 101_667);
});

test("6/12-month reserve requires live plan data and uses its own horizon", () => {
  const waiting = model({ months: 6, serverForecast });
  assert.equal(waiting.reserve.hasData, false);
  assert.equal(waiting.reserve.months, 6);
  assert.equal(waiting.reserve.until, "2027-06-30");
  assert.equal(waiting.reserve.totalKopecks, 0);
  assert.equal(waiting.reserve.monthlyReserveKopecks, 0);
  assert.deepEqual(waiting.reserve.entries, []);
  assert.deepEqual(waiting.reserve.groups, []);
  assert.equal(waiting.reserve.incomplete, false);

  const items = [plan({
    dueDate: "2027-02-01", intervalMonths: 2, expectedAmountKopecks: 300_000,
  })];
  const six = model({ months: 6, serverForecast, items, readings: [] });
  assert.equal(six.reserve.hasData, true);
  assert.equal(six.reserve.until, "2027-06-30");
  assert.deepEqual(six.reserve.entries.map(e => e.date), [
    "2027-02-01", "2027-04-01", "2027-06-01",
  ]);
  assert.equal(six.reserve.totalKopecks, 900_000);
  assert.equal(six.reserve.monthlyReserveKopecks, 150_000);
  assert.deepEqual(six.reserve.groups.map(g => g.month), ["2027-02", "2027-04", "2027-06"]);

  const twelve = model({ months: 12, serverForecast, items, readings: [] });
  assert.equal(twelve.reserve.hasData, true);
  assert.equal(twelve.reserve.until, "2027-12-31");
  assert.equal(twelve.reserve.totalKopecks, 1_800_000);
  assert.equal(twelve.reserve.monthlyReserveKopecks, 150_000);
  assert.deepEqual(twelve.reserve.groups.map(g => [g.month, g.totalKopecks]), [
    ["2027-02", 300_000],
    ["2027-04", 300_000],
    ["2027-06", 300_000],
    ["2027-08", 300_000],
    ["2027-10", 300_000],
    ["2027-12", 300_000],
  ]);
});

test("reserve reports data gaps per month and keeps realized totals independent", () => {
  const items = [
    plan({ id: 1, title: "Без цены", dueDate: "2027-01-15", intervalMonths: 2, expectedAmountKopecks: null }),
    plan({ id: 2, title: "Только пробег", kmRemaining: 100, expectedAmountKopecks: 5000 }),
    plan({ id: 3, title: "Дата и пробег", kmRemaining: 100, dueDate: "2027-02-10", expectedAmountKopecks: 7000 }),
    plan({ id: 4, title: "Без срока", intervalMonths: 1, expectedAmountKopecks: 9000 }),
  ];
  const result = model({
    cost,
    watch,
    includeMarket: false,
    currentMonth: "2024-02",
    months: 3,
    items,
    readings: [],
    today: "2027-01-01",
  });
  assert.equal(result.realized?.totalKopecks, 310_100);
  assert.equal(result.reserve.unknownCount, 2);
  assert.deepEqual(result.reserve.unscheduled, ["Только пробег"]);
  assert.deepEqual(result.reserve.calendarOnly, ["Дата и пробег"]);
  assert.deepEqual(result.reserve.missingTarget, ["Без срока"]);
  assert.equal(result.reserve.incomplete, true);
  assert.equal(result.reserve.totalKopecks, 7000);
  assert.deepEqual(result.reserve.groups.map(g => ({
    month: g.month,
    total: g.totalKopecks,
    priced: g.pricedCount,
    unknown: g.unknownCount,
  })), [
    { month: "2027-01", total: 0, priced: 0, unknown: 1 },
    { month: "2027-02", total: 7000, priced: 1, unknown: 0 },
    { month: "2027-03", total: 0, priced: 0, unknown: 1 },
  ]);
});
