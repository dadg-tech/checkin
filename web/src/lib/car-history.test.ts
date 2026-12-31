import assert from "node:assert/strict";
import test from "node:test";
import type { CarHistoryResponse, Expense, OdometerReading, ServiceLog } from "@shared/types";
import { buildHistory, filterHistory, type HistoryFilter } from "./car-history.ts";

const empty: CarHistoryResponse = {
  year: "2026", availableYears: ["2026"], expenses: [], serviceLogs: [], readings: [],
  issues: [], inspections: [], changeovers: [],
};
const all: HistoryFilter = { year: "2026", month: "", kind: "all", search: "", oldestFirst: false, limit: 50 };
const payment: Expense = {
  id: 1, date: "2026-02-20", category: "service", amountKopecks: 123456, comment: "Мастерская",
  odometerKm: 84200, liters: null, isFullTank: false, missedPrevious: false, source: "manual",
  attachmentCount: 0, createdAt: "", updatedAt: "",
};
const job: ServiceLog = {
  id: 2, kind: "repair", doneDate: payment.date, title: "Замена колодок", amountKopecks: 120000,
  odometerKm: 84200, expenseId: payment.id, maintenanceItemId: null, issueId: null,
  comment: "", attachmentCount: 0, createdAt: "", updatedAt: "",
};

test("refund rows reduce spending and are searchable by their label and signed amount", () => {
  for (const refund of [{ isRefund: true }, { refundOfExpenseId: payment.id }]) {
    const entries = buildHistory({ ...empty, expenses: [
      { ...payment, amountKopecks: 100000 },
      { ...payment, id: 2, amountKopecks: 10000, ...refund },
    ] });
    assert.equal(filterHistory(entries, all).totalKopecks, 90000);
    for (const search of ["возврат", "−100"]) {
      const result = filterHistory(entries, { ...all, search });
      assert.deepEqual(result.items.map(item => item.key), ["expense-2"]);
      assert.equal(result.totalKopecks, -10000);
    }
  }
});

test("общий заказ-наряд даёт один платёж и одну запись со всеми работами", () => {
  const second = { ...job, id: 3, title: "Диагностика", amountKopecks: 3456 };
  const entries = buildHistory({ ...empty, expenses: [payment], serviceLogs: [job, second] });
  assert.equal(entries.length, 1);
  const visit = entries[0]!;
  assert.ok(visit.kind === "operation");
  assert.deepEqual(visit.logs, [job, second]);
  for (const kind of ["all", "expense", "work", "mileage"] as const) {
    const result = filterHistory(entries, { ...all, kind });
    assert.equal(result.totalKopecks, 123456);
    assert.equal(result.counts[1], 1);
  }
  for (const search of [" мастерСКАЯ ", "диагностика", "84 200", "1 234,56"]) {
    assert.deepEqual(filterHistory(entries, { ...all, search }).items, [visit], search);
  }
});

test("при разных датах покупка остаётся в своём месяце, работа не увеличивает итог повторно", () => {
  const fuel = { ...payment, id: 4, category: "fuel" as const, amountKopecks: 10501, odometerKm: null };
  const entries = buildHistory({
    ...empty, expenses: [fuel, payment], serviceLogs: [{ ...job, doneDate: "2026-03-01" }],
  });
  const feb = filterHistory(entries, { ...all, month: "2026-02" });
  assert.deepEqual(feb.counts, [0, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(feb.items.map(item => item.km), [84200, null]);
  assert.equal(feb.totalKopecks, 133957);
  assert.equal(filterHistory(entries, { ...all, kind: "work" }).totalKopecks, 0);
  assert.equal(filterHistory(entries, { ...all, kind: "fuel" }).totalKopecks, 10501);
  assert.equal(filterHistory(entries, { ...all, kind: "mileage" }).totalKopecks, 123456);
  const oldest = filterHistory(entries, { ...all, oldestFirst: true });
  assert.deepEqual(oldest.items, entries.toReversed());
  assert.equal(entries[0]?.date, "2026-03-01");
});

test("скрываются только замеры с той же связанной записью, датой и пробегом", () => {
  const reading: OdometerReading = {
    id: 1, recordedDate: payment.date, odometerKm: 84200, source: "expense",
    expenseId: payment.id, serviceLogId: null, createdAt: "",
  };
  const entries = buildHistory({
    ...empty, expenses: [payment], serviceLogs: [job], readings: [
      reading, { ...reading, id: 2, source: "service", serviceLogId: job.id, expenseId: null },
      { ...reading, id: 3, odometerKm: 84201 }, { ...reading, id: 4, recordedDate: "2026-02-19" },
      { ...reading, id: 5, expenseId: null, source: "manual" },
    ],
  });
  assert.deepEqual(entries.flatMap(item => item.kind === "reading" ? [item.reading.id] : []), [3, 5, 4]);
});

test("оба показания пробега доступны для поиска в одном визите", () => {
  const entries = buildHistory({
    ...empty, expenses: [payment], serviceLogs: [{ ...job, odometerKm: 84230 }],
  });
  assert.equal(entries.length, 1);
  for (const search of ["84 200", "84 230"]) {
    assert.deepEqual(filterHistory(entries, { ...all, search }).items, entries);
  }
});

test("осмотр, проблема и смена шин доступны без расходов и различаются даже при совпадении id", () => {
  const entries = buildHistory({
    ...empty,
    issues: [{
      id: 1, title: "Стёкла", description: "Скол сбоку", severity: "low", status: "open",
      reportedDate: "2026-05-01", reportedOdometerKm: null, maintenanceItemId: null,
      resolvedAt: null, resolvedLogId: null, createdAt: "", updatedAt: "",
    }],
    inspections: [{
      id: 1, name: "После зимы", items: ["Лобовое стекло"], date: "2026-04-30",
      odometerKm: 86000, failedIndexes: [0], createdIssueIds: [1],
    }],
    changeovers: [{ id: 1, date: "2026-04-12", season: "summer", odometerKm: 85800 }],
  });
  assert.equal(new Set(entries.map(entry => entry.key)).size, 3);
  for (const kind of ["inspection", "issue", "tires"] as const) {
    assert.deepEqual(filterHistory(entries, { ...all, kind }).items.map(item => item.kind), [kind]);
  }
  assert.equal(filterHistory(entries, { ...all, search: "скол" }).items[0]?.kind, "issue");
  assert.equal(filterHistory(entries, { ...all, search: "лобовое" }).items[0]?.kind, "inspection");
  assert.equal(filterHistory(entries, { ...all, kind: "expense" }).items.length, 0);
});
