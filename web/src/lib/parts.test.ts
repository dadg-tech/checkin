import assert from "node:assert/strict";
import test from "node:test";
import type { InstalledPart, PartCandidate } from "@shared/types";
import { groupPartCandidates, matchesPart, partHistories, partPositionKey, partPositionLabel, planBudgetSummary } from "./parts.ts";

function install(serviceLogId: number, doneDate: string, odometerKm: number | null, changes: Partial<InstalledPart> = {}): InstalledPart {
  return {
    id: String(serviceLogId), name: "Передние колодки", zone: "brakes", sku: "ATE", purchaseUrl: "",
    expenseId: null, amountKopecks: null, serviceLogId, doneDate, odometerKm, ...changes,
  };
}

test("История позиции сохраняется при смене артикула и отделена от соседних деталей", () => {
  const first = install(1, "2024-01-03", 48100);
  const latest = install(2, "2025-02-02", 67200, { sku: "TRW", name: "передние  КОЛОДКИ" });
  const third = install(3, "2024-09-11", 54100, { name: "Задние колодки" });
  const otherZone = install(4, "2024-10-12", 57100, { zone: "front" });
  const history = partHistories([first, third, latest, otherZone], 71200);
  assert.equal(history.length, 3);
  assert.deepEqual(history[0], { current: latest, distanceKm: 4000, previous: [{ part: first, distanceKm: 19100 }] });
});

test("Пропуск, откат пробега и несколько визитов в один день", () => {
  const rows = [24000, null, 65123, 65000].map((km, i) => install(i, "2025-09-01", km));
  const [history] = partHistories(rows, 62000);
  assert.equal(history?.current.serviceLogId, 3);
  assert.equal(history?.distanceKm, null);
  assert.deepEqual(history?.previous.map(entry => entry.distanceKm), [null, null, null]);
  assert.equal(partHistories(rows, 65000)[0]?.distanceKm, 0);
  assert.deepEqual(partHistories([], 99000), []);
});

test("Ось и сторона разделяют одноимённые позиции, производитель и артикул остаются в истории", () => {
  const left = install(1, "2024-01-03", 0, { name: "Диск", axle: "front", side: "left", manufacturer: "A", sku: "001" });
  const right = { ...left, side: "right" } as const;
  const rear = { ...left, axle: "rear" } as const;
  const unspecified = { ...left, side: undefined, axle: undefined };
  const next = { ...left, serviceLogId: 2, doneDate: "2025-02-02", name: " диск ", manufacturer: "B", sku: "002", odometerKm: 400 };
  assert.equal(partPositionLabel(left), "Диск · передняя ось · слева");
  assert.equal(partPositionLabel(unspecified), "Диск");
  assert.equal(partPositionKey(left), partPositionKey(next));
  const history = partHistories([left, right, rear, unspecified, next], 600);
  assert.equal(history.length, 4);
  assert.deepEqual(history[0], { current: next, distanceKm: 200, previous: [{ part: left, distanceKm: 400 }] });
  assert.ok(history.slice(1).every(row => !row.previous.length));
});

test("Нули доступны для расчёта, а отсутствующий или более ранний замер не даёт дистанции", () => {
  const part = install(1, "2025-09-01", 0);
  assert.equal(partHistories([part], 0, part.doneDate)[0]?.distanceKm, 0);
  assert.equal(partHistories([part], 12, "2025-09-02")[0]?.distanceKm, 12);
  assert.equal(partHistories([part], 0, null)[0]?.distanceKm, null);
  assert.equal(partHistories([part], null)[0]?.distanceKm, null);
  assert.equal(partHistories([part], 20, "2025-08-31")[0]?.distanceKm, null);
  assert.equal(partHistories([part], 10_000_000)[0]?.distanceKm, null);
  assert.equal(partHistories([part], 45.5)[0]?.distanceKm, null);
  assert.equal(partHistories([{ ...part, odometerKm: null }], 20)[0]?.distanceKm, null);
  assert.equal(partHistories([{ ...part, odometerKm: -1 }], 20)[0]?.distanceKm, null);
});

test("Поиск по коду и марке допускает разделители, различает бренды и сохраняет исходные строки", () => {
  const part = install(1, "2025-09-01", 0, { manufacturer: "Ac-Me", sku: "00a-10 / B" });
  const other = { ...part, manufacturer: "Другой" };
  assert.ok(matchesPart(part, " 00A.10b", "ac me"));
  assert.ok(!matchesPart(part, "000A10b", ""));
  assert.ok(!matchesPart(part, "00A10b", "Другой"));
  assert.ok(matchesPart(other, "00A10b", "другой"));
  assert.ok(matchesPart(part, "", ""));
  assert.ok(!matchesPart(part, ".", ""));
  assert.deepEqual([part.manufacturer, part.sku], ["Ac-Me", "00a-10 / B"]);
  const legacy = install(2, "2025-09-02", 123, { sku: "Ac-Me 00a-10 / B" });
  assert.ok(matchesPart(legacy, "00A10", "AcMe"));
});

function candidate(id: string, changes: Partial<PartCandidate> = {}): PartCandidate {
  return { id, name: "Диск", zone: "brakes", axle: "front", sku: id, purchaseUrl: "", savedAt: "2026-12-01", ...changes };
}

test("groups plan variants by position and sorts by tier, price and newest save date", () => {
  const input = [
    candidate("unknown"),
    candidate("expensive", { tier: "brand", amountKopecks: 800 }),
    candidate("unpriced", { tier: "brand", amountKopecks: null }),
    candidate("analog", { tier: "analog", amountKopecks: 400 }),
    candidate("cheap", { tier: "brand", amountKopecks: 600 }),
    candidate("oem", { tier: "oem", amountKopecks: 1000, name: " диск " }),
    candidate("newer", { tier: "brand", amountKopecks: 600, savedAt: "2026-12-02" }),
  ];
  const [group] = groupPartCandidates(input);
  assert.deepEqual(group?.variants.map(({ id }) => id), ["oem", "newer", "cheap", "expensive", "unpriced", "analog", "unknown"]);
  assert.equal(group?.minPriceKopecks, 400);
  assert.equal(group?.maxPriceKopecks, 1000);
  assert.equal(group?.savingsKopecks, 600);
  assert.equal(input[0]?.id, "unknown");
});

test("compares the budget once per position and counts missing prices separately", () => {
  const groups = groupPartCandidates([
    candidate("oem", { amountKopecks: 1000 }),
    candidate("alternative", { amountKopecks: 800 }),
    candidate("rear", { axle: "rear", amountKopecks: 300 }),
    candidate("rear-alternative", { axle: "rear", amountKopecks: 300 }),
    candidate("left", { side: "left" }),
  ]);
  assert.deepEqual(groups.map(({ savingsKopecks }) => savingsKopecks), [200, null, null]);
  assert.deepEqual(planBudgetSummary(groups), {
    pricedPositions: 2, totalPositions: 3, minTotalKopecks: 1100, maxTotalKopecks: 1300, savingsKopecks: 200,
  });
});
