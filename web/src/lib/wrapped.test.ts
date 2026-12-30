import assert from "node:assert/strict";
import test from "node:test";
import type { MonthlySummaryResponse } from "@shared/types";
import { buildWrapped } from "./wrapped.ts";

const summary: MonthlySummaryResponse = {
  month: "2026-09",
  entryCount: 42,
  distanceKm: 18_420,
  fuelCount: 1,
  totalLiters: 1_842,
  serviceVisitCount: 7,
  totalKopecks: 28_640_000,
  byCategory: [
    { category: "fuel", count: 1, totalKopecks: 12_000_000, sharePercent: 42 },
    { category: "wash", count: 34, totalKopecks: 3_400_000, sharePercent: 12 },
    { category: "service", count: 7, totalKopecks: 13_240_000, sharePercent: 46 },
  ],
  costPerKmKopecks: null,
  costPerDayKopecks: null,
  trackingStartedOn: null,
  availableMonths: [],
};

test("годовые итоги повторяют показания сводки в карточке и в Telegram", () => {
  const card = buildWrapped("BMW", "year", summary);
  assert.ok(card);
  assert.equal(card.period, "2026 год");
  assert.equal(card.filename, "checkin-2026.png");
  assert.equal(card.hero.value, "18\u00a0420\u00a0км");
  assert.ok(card.comparison);
  const plain = card.text.replaceAll("\u00a0", " ");
  for (const piece of ["BMW", "2026", "18 420 км", "1 842 л", "34 мойки", "7 визитов", "286 400 ₽"]) {
    assert.ok(plain.includes(piece), `missing ${piece}`);
  }
  for (const metric of card.metrics) assert.ok(card.text.includes(metric.value));
});

test("без замеров и литров показываем расходы с копейками и число заправок", () => {
  const card = buildWrapped("Ока", "month", {
    ...summary, distanceKm: null, totalLiters: 0, totalKopecks: 10205, serviceVisitCount: 11,
    byCategory: [{ category: "wash", count: 21, totalKopecks: 9000, sharePercent: 88 }],
  });
  assert.ok(card);
  assert.equal(card.period, "Сентябрь 2026");
  assert.equal(card.filename, "checkin-2026-09.png");
  assert.equal(card.hero.value, "102,05\u00a0₽");
  assert.equal(card.comparison, null);
  assert.match(card.text, /1 заправка\n🧽 21 мойка\n🔧 11 визитов в сервис/);
  assert.doesNotMatch(card.text, /экватора|км|л топлива/);
});

test("пустой период пропускаем, пробег или работа без расходов достаточны", () => {
  const empty = {
    ...summary, entryCount: 0, totalKopecks: 0, totalLiters: 0, fuelCount: 0,
    byCategory: [], distanceKm: null, serviceVisitCount: 0,
  };
  assert.equal(buildWrapped("BMW", "year", empty), null);
  const visit = buildWrapped("BMW", "month", { ...empty, serviceVisitCount: 1 });
  assert.match(visit!.text, /1 визит в сервис/);
  const trip = buildWrapped("BMW", "year", { ...empty, distanceKm: 40_075 });
  assert.equal(trip?.comparison, "Вокруг Земли × 1");
});

test("shared recaps identify partial distance and the actual reading dates", () => {
  const partial = { ...summary, distanceCoverage: { complete: false, fromDate: "2026-09-09", toDate: "2026-09-25" } };
  const year = buildWrapped("Car", "year", partial);
  assert.equal(year?.hero.label, "Пробег за часть года");
  assert.match(year!.text, /Пробег за часть года .*9–25 сентября/);
  assert.match(buildWrapped("Car", "month", partial)!.text, /Пробег за часть месяца .*9–25 сентября/);
});
