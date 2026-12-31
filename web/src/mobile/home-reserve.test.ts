import assert from "node:assert/strict";
import test from "node:test";
import type { ForecastResult, MaintenanceItem, OdometerReading } from "@shared/types";
import { buildHomeReserve, HOME_RESERVE_DAYS, homeReserveUntil } from "./home-reserve.ts";

function plan(fields: Partial<MaintenanceItem>): MaintenanceItem {
  return {
    id: 1, kind: "service", title: "Замена масла", notes: "",
    intervalMonths: null, intervalKm: null, lastDoneDate: null, lastDoneOdometerKm: null,
    dueDate: null, dueOdometerKm: null, remindDaysBefore: 14, remindKmBefore: 1000, status: "ok",
    daysRemaining: null, kmRemaining: null, estimatedDueDate: null, createdAt: "", updatedAt: "",
    ...fields,
  };
}

function reading(recordedDate: string, odometerKm: number): OdometerReading {
  return { id: 1, recordedDate, odometerKm, source: "manual", createdAt: "", expenseId: null, serviceLogId: null };
}

const serverForecast: ForecastResult = {
  until: "2027-04-30",
  entries: [{
    itemId: 99, title: "Серверный прогноз", date: "2027-02-10",
    amountKopecks: 100_000, source: "plan", reason: "date",
  }],
  totalKopecks: 100_000,
  monthlyReserveKopecks: 33_334,
  unknownCount: 0,
  missingTarget: [],
  unscheduled: [],
  calendarOnly: [],
  incomplete: false,
};

test("90-day horizon counts today and day 90, then excludes day 91", () => {
  const today = "2027-02-01";
  assert.equal(HOME_RESERVE_DAYS, 90);
  assert.equal(homeReserveUntil(today), "2027-05-01");
  const model = buildHomeReserve({
    today,
    items: [
      plan({ id: 1, title: "Сегодня", dueDate: "2027-02-01", expectedAmountKopecks: 3_000 }),
      plan({ id: 2, title: "День 90", dueDate: "2027-05-01", expectedAmountKopecks: 1_000 }),
      plan({ id: 3, title: "День 91", dueDate: "2027-05-02", expectedAmountKopecks: 2_000 }),
    ],
    readings: [reading("2027-01-01", 1_000), reading("2027-02-01", 2_000)],
  });
  assert.equal(model.source, "live");
  assert.equal(model.until, "2027-05-01");
  assert.deepEqual(model.entries.map(entry => entry.title), ["Сегодня", "День 90"]);
  assert.equal(model.totalKopecks, 4_000);
  assert.equal(model.pricedCount, 2);
  assert.equal(model.monthlyReserveKopecks, 1_334);
});

test("the next known payment combines costs on the same day and differs from the monthly average", () => {
  const model = buildHomeReserve({
    today: "2026-12-30",
    items: [
      plan({ id: 1, dueDate: "2027-01-01" }),
      plan({ id: 2, dueDate: "2027-01-09", expectedAmountKopecks: 1_800_000 }),
      plan({ id: 3, dueDate: "2027-02-09", expectedAmountKopecks: 300_000 }),
    ],
    templates: [{ id: 1, name: "Parking", nextDueDate: "2027-01-09", recurrenceKind: "yearly", recurrenceDay: 9, recurrenceMonth: 1, amountKopecks: 60_000 }],
    readings: [],
  });
  assert.deepEqual(model.nextPayment, { date: "2027-01-09", amountKopecks: 1_860_000 });
  assert.equal(model.monthlyReserveKopecks, 720_000);
  assert.equal(model.unknownCount, 1);
});

test("an overdue item counts once today and then only future intervals", () => {
  const model = buildHomeReserve({
    today: "2027-01-01",
    items: [plan({ id: 1, dueDate: "2025-01-01", intervalMonths: 1, expectedAmountKopecks: 5_000, status: "overdue" })],
    readings: [],
  });
  assert.deepEqual(model.entries.filter(entry => entry.source !== "recurring").map(entry => [entry.date, entry.reason]), [
    ["2027-01-01", "overdue"],
    ["2027-02-01", "date"],
    ["2027-03-01", "date"],
  ]);
  assert.equal(model.totalKopecks, 15_000);
});

test("recurring occurrences count separately while duplicate items and entries count once", () => {
  const item = plan({
    id: 1, title: "Масло", dueDate: "2027-01-10", intervalMonths: 1, expectedAmountKopecks: 1_000,
  });
  const live = buildHomeReserve({
    today: "2027-01-01",
    items: [item, item, plan({ id: 2, title: "Масло", dueDate: "2027-01-10", expectedAmountKopecks: 500 })],
    readings: [],
  });
  assert.deepEqual(live.entries.map(entry => entry.key), [
    "maintenance:1:2027-01-10", "maintenance:2:2027-01-10", "maintenance:1:2027-02-10", "maintenance:1:2027-03-10",
  ]);
  assert.equal(live.totalKopecks, 3_500);

  const server = buildHomeReserve({
    today: "2027-01-01",
    serverForecast: {
      ...serverForecast,
      until: "2027-03-31",
      entries: [
        { itemId: 7, title: "Дубль", date: "2027-02-01", amountKopecks: 700, source: "plan", reason: "date" },
        { itemId: 7, title: "Дубль", date: "2027-02-01", amountKopecks: 700, source: "plan", reason: "date" },
        { itemId: 8, title: "Отдельное", date: "2027-02-01", amountKopecks: 300, source: "history", reason: "date" },
      ],
    },
  });
  assert.equal(server.source, "server");
  assert.equal(server.totalKopecks, 1_000);
  assert.equal(server.entries.length, 2);
});

test("live data replaces the server forecast instead of adding both", () => {
  const model = buildHomeReserve({
    today: "2027-01-01",
    serverForecast,
    items: [plan({ id: 1, title: "Живой план", dueDate: "2027-02-01", expectedAmountKopecks: 200_000 })],
    readings: [],
  });
  assert.equal(model.source, "live");
  assert.equal(model.totalKopecks, 200_000);
  assert.deepEqual(model.entries.map(entry => entry.title), ["Живой план"]);
});

test("live rebuild preserves server estimated obligations", () => {
  const taxEntry = {
    itemId: 0, title: "Транспортный налог за 2026 год (оценка)", date: "2027-02-15",
    amountKopecks: 600_000, source: "estimated" as const, reason: "estimated" as const,
  };
  const withTax: ForecastResult = {
    ...serverForecast,
    entries: [...serverForecast.entries, taxEntry],
    totalKopecks: 700_000,
    monthlyReserveKopecks: 233_334,
  };
  const model = buildHomeReserve({
    today: "2027-01-01",
    serverForecast: withTax,
    items: [plan({ id: 1, title: "Живой план", dueDate: "2027-02-01", expectedAmountKopecks: 200_000 })],
    readings: [],
  });
  assert.equal(model.source, "live");
  assert.deepEqual(model.entries.map(entry => entry.title), ["Живой план", taxEntry.title]);
  assert.equal(model.entries[1]?.key, `estimated:${taxEntry.date}:${taxEntry.title}`);
  assert.equal(model.totalKopecks, 800_000);
  assert.equal(model.monthlyReserveKopecks, 266_667);
});

test("unknown prices and missing mileage are gaps, not zero-cost items", () => {
  const model = buildHomeReserve({
    today: "2027-01-01",
    items: [
      plan({ id: 1, title: "Без цены", dueDate: "2027-01-15", expectedAmountKopecks: null }),
      plan({ id: 2, title: "Только пробег", kmRemaining: 100, expectedAmountKopecks: 5_000 }),
      plan({ id: 3, title: "Дата и пробег", kmRemaining: 100, dueDate: "2027-02-10", expectedAmountKopecks: 7_000 }),
      plan({ id: 4, title: "Без срока", intervalMonths: 1, expectedAmountKopecks: 9_000 }),
    ],
    readings: [],
  });
  assert.equal(model.totalKopecks, 7_000);
  assert.equal(model.pricedCount, 1);
  assert.equal(model.unknownCount, 1);
  assert.deepEqual(model.unscheduled, ["Только пробег"]);
  assert.deepEqual(model.calendarOnly, ["Дата и пробег"]);
  assert.deepEqual(model.missingTarget, ["Без срока"]);
  assert.equal(model.incomplete, true);
  assert.equal(model.monthlyReserveKopecks, 2_334);

  const allUnknown = buildHomeReserve({
    today: "2027-01-01",
    items: [plan({ id: 1, title: "Без цены", dueDate: "2027-01-15", expectedAmountKopecks: null })],
    readings: [],
  });
  assert.equal(allUnknown.totalKopecks, 0);
  assert.equal(allUnknown.nextPayment, undefined);
  assert.equal(allUnknown.pricedCount, 0);
  assert.equal(allUnknown.unknownCount, 1);
});

test("missing forecast data stays unavailable and an empty live plan stays empty", () => {
  const unavailable = buildHomeReserve({ today: "2027-01-01" });
  assert.equal(unavailable.source, "none");
  assert.equal(unavailable.hasData, false);
  assert.equal(unavailable.entries.length, 0);
  assert.equal(unavailable.pricedCount, 0);

  const missingTemplates = buildHomeReserve({ today: "2027-01-01", items: [], readings: [] });
  assert.equal(missingTemplates.hasData, true);
  assert.equal(missingTemplates.partialCoverage, true);

  const empty = buildHomeReserve({ today: "2027-01-01", items: [], readings: [], templates: [] });
  assert.equal(empty.source, "live");
  assert.equal(empty.hasData, true);
  assert.equal(empty.entries.length, 0);
  assert.equal(empty.incomplete, false);
});

test("server fallback also trims entries to the 90-day horizon", () => {
  const model = buildHomeReserve({
    today: "2027-02-01",
    serverForecast: {
      ...serverForecast,
      until: "2027-06-30",
      entries: [
        { itemId: 1, title: "В срок", date: "2027-05-01", amountKopecks: 1_000, source: "plan", reason: "date" },
        { itemId: 2, title: "Позже", date: "2027-05-02", amountKopecks: 2_000, source: "plan", reason: "date" },
        { itemId: 3, title: "Вчера", date: "2027-01-31", amountKopecks: 3_000, source: "plan", reason: "date" },
      ],
    },
  });
  assert.deepEqual(model.entries.map(entry => entry.title), ["В срок"]);
  assert.equal(model.totalKopecks, 1_000);
});

test("short or stale server forecasts provide a partial reserve even when there are no rows", () => {
  const today = "2027-02-01";
  const fallback = { ...serverForecast, asOf: today, entries: [] };
  for (const serverForecast of [fallback, { ...fallback, asOf: "2027-01-31", until: "2027-05-01" }]) {
    const model = buildHomeReserve({ today, serverForecast, templates: [] });
    assert.equal(model.partialCoverage, true);
    assert.deepEqual(model.entries, []);
  }
  const exact = buildHomeReserve({ today, serverForecast: { ...fallback, until: "2027-05-01" }, templates: [] });
  assert.equal(exact.partialCoverage, false);
});

test("maintenance occurrences after day 90 do not introduce mileage gaps", () => {
  const model = buildHomeReserve({
    today: "2027-02-01",
    items: [plan({ dueDate: "2027-07-01", intervalKm: 10_000 })],
    readings: [],
    templates: [],
  });
  assert.deepEqual(model.unscheduled, []);
  assert.equal(model.incomplete, false);
});

test("loaded maintenance without mileage or summary keeps calendar costs and signals partial coverage", () => {
  const model = buildHomeReserve({
    today: "2027-02-01",
    items: [
      plan({ dueDate: "2027-04-01", expectedAmountKopecks: 30_000 }),
      plan({ id: 2, title: "Mileage only", dueOdometerKm: 100_000 }),
    ],
    templates: [],
  });
  assert.equal(model.partialCoverage, true);
  assert.equal(model.hasData, true);
  assert.equal(model.totalKopecks, 30_000);
  assert.deepEqual(model.entries.map(entry => entry.date), ["2027-04-01"]);
  assert.deepEqual(model.unscheduled, ["Mileage only"]);
});

test("overlap review matches in the exact window and preserves distinct payments and known prices", () => {
  const permit = {
    id: 1, name: "  PERMIT ", amountKopecks: 30_000, nextDueDate: "2027-05-01",
    recurrenceKind: "yearly" as const, recurrenceDay: 1, recurrenceMonth: 5,
  };
  const model = buildHomeReserve({
    today: "2027-02-01",
    items: [
      plan({ title: "Permit", dueDate: "2027-05-01", expectedAmountKopecks: 30_000 }),
      plan({ id: 2, title: "Road tax", dueDate: "2027-05-01" }),
      plan({ id: 3, title: "Later", dueDate: "2027-05-02", expectedAmountKopecks: 50_000 }),
    ],
    readings: [],
    templates: [
      permit, { ...permit, id: 2 },
      { ...permit, id: 3, name: "Road tax", amountKopecks: 20_000 },
      { ...permit, id: 4, name: "Later", nextDueDate: "2027-05-02", amountKopecks: 50_000 },
    ],
  });
  assert.equal(model.hasOverlaps, true);
  assert.equal(model.incomplete, true);
  assert.equal(model.totalKopecks, 80_000);
  assert.deepEqual(model.nextPayment, { date: "2027-05-01", amountKopecks: 80_000 });
  assert.equal(model.unknownCount, 1);
  assert.deepEqual(model.entries.map(entry => entry.key), [
    "maintenance:1:2027-05-01", "maintenance:2:2027-05-01",
    "recurring:2:2027-05-01", "recurring:3:2027-05-01",
  ]);
});

test("recurring payments use the outstanding schedule and preserve unknown prices", () => {
  const postponed = {
    id: 1, name: "Insurance", amountKopecks: 2_000, nextDueDate: "2027-02-27",
    recurrenceKind: "monthly" as const, recurrenceDay: 15,
  };
  const unknown = {
    id: 2, name: "Permit", amountKopecks: null, nextDueDate: "2027-05-01",
    recurrenceKind: "yearly" as const, recurrenceDay: 1, recurrenceMonth: 5,
  };
  const model = buildHomeReserve({
    today: "2027-02-01",
    items: [plan({ dueDate: "2027-02-27", expectedAmountKopecks: 1_000 })],
    readings: [],
    templates: [postponed, postponed, unknown, { ...unknown, id: 3, nextDueDate: "2027-05-02" }],
  });
  assert.deepEqual(model.entries.map(entry => entry.key), [
    "maintenance:1:2027-02-27",
    "recurring:1:2027-02-27",
    "recurring:1:2027-03-15",
    "recurring:1:2027-04-15",
    "recurring:2:2027-05-01",
  ]);
  assert.equal(model.totalKopecks, 7_000);
  assert.equal(model.unknownCount, 1);
  assert.equal(model.entries.at(-1)?.amountKopecks, null);

  const confirmed = { ...postponed, nextDueDate: "2027-03-15", lastConfirmedDate: "2027-02-27" };
  const afterConfirmation = buildHomeReserve({ today: "2027-02-27", templates: [confirmed] });
  assert.deepEqual(afterConfirmation.entries.map(entry => entry.date), ["2027-03-15", "2027-04-15", "2027-05-15"]);
});
