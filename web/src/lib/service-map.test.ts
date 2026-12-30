import assert from "node:assert/strict";
import test from "node:test";
import type { Expense, MaintenanceItem, ServiceMapLog, ServiceMapResponse, Warranty } from "@shared/types";
import { buildServiceMap, distanceSince, isBmw, zoneIds, zoneSummary, zoneTotal } from "./service-map.ts";

function log(id: number, amountKopecks: number | null, expenseId: number | null = null): ServiceMapLog {
  return {
    id, kind: "repair", title: "Ремонт", doneDate: "2026-01-10", odometerKm: 40100,
    amountKopecks, comment: "", maintenanceItemId: null, issueId: null, expenseId,
    attachmentCount: 0, createdAt: "", updatedAt: "",
  };
}

function expense(id: number, amountKopecks: number): Expense {
  return {
    id, category: "service", source: "manual", date: "2025-12-31", comment: "Работы",
    amountKopecks, liters: null, odometerKm: null, attachmentCount: 0, isFullTank: false,
    missedPrevious: false, createdAt: "", updatedAt: "",
  };
}

const warranty: Warranty = {
  expenseId: 10, title: "Гарантия на работы", id: "1", startDate: "2026-01-10", months: 12,
  startKm: null, distanceKm: null, endKm: null, estimatedDate: null, endDate: "2027-01-10",
  expired: false, dueSoon: false, attachmentCount: 1,
};

test("для BMW доступны восемь узлов, марку можно определить по полному VIN", () => {
  assert.equal(zoneIds.length, 8);
  for (const name of ["BMW 530i", "Моя БМВ", "bmwX5", "BMW530d"]) {
    assert.equal(isBmw({ name, spec: "" }), true, name);
  }
  const car = { name: "Ласточка", spec: "2021" };
  assert.equal(isBmw(car, "X4XJC59000A123456"), true);
  assert.equal(isBmw(car, "X4X"), false);
  assert.equal(isBmw({ ...car, spec: "BMW · G30" }), true);
  assert.equal(isBmw({ name: "ALPINA", spec: "BMWish" }, "WVWZZZ3CZEE000001"), false);
});

test("общую сумму не приписываем каждому узлу, известные цены строк складываем в копейках", () => {
  const receipt = { expenseId: 10, amountKopecks: 60002, shared: true };
  const source: ServiceMapResponse = {
    logs: [
      { ...log(1, 10001), receipt }, { ...log(2, 50001), receipt }, { ...log(3, null), receipt },
      log(4, 40000, 11), log(5, 100, 12),
    ],
    expenses: [expense(1, 99), expense(2, 999)],
    assignments: [
      { target: "log", id: 1, zones: ["engine"] }, { target: "log", id: 2, zones: ["front"] },
      { target: "log", id: 3, zones: ["body"] }, { target: "log", id: 4, zones: ["front", "engine"] },
      { target: "expense", id: 1, zones: ["front"] }, { target: "expense", id: 2, zones: ["rear", "front"] },
    ],
  };
  const { byZone, visit, unassigned } = buildServiceMap(source, [], [], [], [warranty]);
  assert.equal(zoneTotal(byZone.engine), 10001);
  assert.equal(zoneTotal(byZone.front), 50100);
  assert.equal(zoneTotal(byZone.body), null);
  assert.equal(zoneTotal(byZone.rear), null);
  assert.deepEqual(visit.map((row) => row.id), [3, 2, 1]);
  assert.deepEqual(unassigned.map((row) => row.id), [5]);
  assert.equal(buildServiceMap(source, [], [], [], [{ ...warranty, expired: true }]).visit.length, 0);
});

test("восстановленный расход не дублирует цену работы, потерявшей ссылку на платёж", () => {
  const { byZone } = buildServiceMap({
    logs: [log(4, 10001)], expenses: [expense(8, 10001)],
    assignments: [{ target: "log", id: 4, zones: ["brakes"] }, { target: "expense", id: 8, zones: ["brakes"] }],
  }, [], [], [], []);
  assert.equal(byZone.brakes.length, 2);
  assert.equal(zoneTotal(byZone.brakes), 10001);
});

test("узел с одним симптомом не пуст, старая заметка остаётся доступной до назначения", () => {
  const { stats, unassigned, visit } = buildServiceMap({
    logs: [], expenses: [], assignments: [{ target: "symptom", id: 2, zones: ["electrical"] }],
  }, [], [], [
    { id: 1, note: "Вибрация", date: "2026-01-01", odometerKm: null },
    { id: 2, note: "Моргает свет", date: "2026-01-02", odometerKm: 12345 },
  ], []);
  assert.deepEqual(stats.electrical, { count: 1, status: "none" });
  assert.deepEqual(unassigned.map((row) => row.title), ["Вибрация"]);
  assert.equal(visit.length, 2);
});

test("пробег с работы требует сопоставимых показаний", () => {
  assert.equal(distanceSince(92340, 86100), 6240);
  assert.equal(distanceSince(92340, 92340), 0);
  for (const recorded of [null, 0, 95000]) assert.equal(distanceSince(92340, recorded), null);
});

test("zoneSummary различает no_data и ok, берёт последнюю работу, ближайшее дело и расходы", () => {
  const empty = zoneSummary([], "none");
  assert.deepEqual(empty, {
    status: "no_data", lastWork: null, nextAction: null, spendKopecks: null, recordCount: 0,
  });
  assert.equal(zoneSummary([], "ok").status, "no_data");

  const oldLog = { ...log(1, 10001, 101), title: "Старая работа", doneDate: "2025-01-10" };
  const newLog = { ...log(2, 20002, 102), title: "Новая работа", doneDate: "2026-01-10" };
  const task = (overrides: Partial<MaintenanceItem> = {}): MaintenanceItem => ({
    id: 1, kind: "service", title: "Масло", notes: "", intervalMonths: null, intervalKm: null,
    lastDoneDate: null, lastDoneOdometerKm: null, dueDate: "2027-01-01", dueOdometerKm: null,
    remindDaysBefore: 14, remindKmBefore: 1000, status: "ok", daysRemaining: 30, kmRemaining: null,
    estimatedDueDate: null, createdAt: "", updatedAt: "", ...overrides,
  });

  const { byZone, stats } = buildServiceMap({
    logs: [newLog, oldLog],
    expenses: [],
    assignments: [
      { target: "log", id: 1, zones: ["engine"] },
      { target: "log", id: 2, zones: ["engine"] },
      { target: "maintenance", id: 1, zones: ["engine"] },
      { target: "maintenance", id: 2, zones: ["engine"] },
      { target: "issue", id: 1, zones: ["engine"] },
    ],
  }, [task({ id: 1, status: "due_soon", dueDate: "2026-02-01" }), task({ id: 2, status: "ok", dueDate: "2026-01-15" })], [{
    id: 1, title: "Люфт", description: "", severity: "low", status: "open", reportedDate: "2026-01-01",
    reportedOdometerKm: null, maintenanceItemId: null, resolvedAt: null, resolvedLogId: null,
    createdAt: "", updatedAt: "",
  }], [], []);

  assert.equal(stats.engine.status, "issue");
  const summary = zoneSummary(byZone.engine, stats.engine.status);
  assert.equal(summary.status, "issue");
  assert.equal(summary.recordCount, 5);
  assert.equal(summary.lastWork?.title, "Новая работа");
  assert.equal(summary.nextAction?.title, "Люфт");
  assert.equal(summary.spendKopecks, 30003);

  const calm = zoneSummary(byZone.engine.filter((entry) => entry.target === "log"), "none");
  assert.equal(calm.status, "ok");
  assert.equal(calm.lastWork?.title, "Новая работа");
  assert.equal(calm.nextAction, null);
});

test("only high severity issues use the urgent marker, even with multiple records in one zone", () => {
  const issue = {
    id: 1, title: "Noise", description: "", status: "open" as const, reportedDate: "2026-01-01",
    reportedOdometerKm: null, maintenanceItemId: null, resolvedAt: null, resolvedLogId: null,
    createdAt: "", updatedAt: "",
  };
  for (const severity of ["low", "medium", "high"] as const) {
    const map = buildServiceMap({
      logs: [], expenses: [],
      assignments: [{ target: "issue", id: 1, zones: ["front"] }, { target: "issue", id: 2, zones: ["front"] }],
    }, [], [{ ...issue, severity: "low" }, { ...issue, id: 2, severity }], [], []);
    assert.equal(map.stats.front.status, severity === "high" ? "urgent" : "issue");
    assert.equal(zoneSummary(map.byZone.front, map.stats.front.status).status, map.stats.front.status);
  }
});
