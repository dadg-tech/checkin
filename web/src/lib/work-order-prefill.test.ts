import assert from "node:assert/strict";
import test from "node:test";
import { prefillWorkOrderFromEstimate, workOrderVisitComment } from "./work-order-prefill.ts";

const today = "2026-03-01";

test("prefill keeps recognized jobs and the agreed total without inventing a date", () => {
  const draft = prefillWorkOrderFromEstimate("Замена масла 1 800\nФильтр 1 400\nИтого 3 200", today);
  assert.deepEqual(draft.items, [
    { name: "Замена масла", amountKopecks: 180000 },
    { name: "Фильтр", amountKopecks: 140000 },
  ]);
  assert.equal(draft.totalKopecks, 320000);
  assert.equal(draft.date, "");
  assert.equal(draft.odometerKm, null);
  assert.equal(draft.title, "");
  assert.match(draft.text, /Замена масла 1 800/);
  assert.equal(draft.file, undefined);
});

test("prefill lifts date, odometer and workshop off the job list", () => {
  const draft = prefillWorkOrderFromEstimate([
    "СТО Север",
    "Заказ-наряд от 8.2.2025",
    "Пробег 85 630",
    "Замена масла 1 800",
    "Итого 1 800",
  ].join("\n"), today, { title: "Утечка масла" });
  assert.equal(draft.date, "2025-02-08");
  assert.equal(draft.odometerKm, 85630);
  assert.equal(draft.title, "СТО Север");
  assert.equal(draft.totalKopecks, 180000);
  assert.deepEqual(draft.items.map(item => item.name), ["Замена масла"]);
  assert.doesNotMatch(draft.text, /СТО Север|85\s?630|8\.2\.2025/);
});

test("prefill uses the linked job title when the document names no workshop", () => {
  const draft = prefillWorkOrderFromEstimate("Ремонт подвески 35 000", today, { title: "Подтёки масла" });
  assert.equal(draft.title, "Подтёки масла");
  assert.equal(draft.totalKopecks, 3500000);
  assert.deepEqual(draft.items, [{ name: "Ремонт подвески", amountKopecks: 3500000 }]);
});

test("prefill does not treat a priced service line or two dates as a shop and a visit date", () => {
  const priced = prefillWorkOrderFromEstimate("Сервис кондиционера 4 500", today, { title: "Климат" });
  assert.equal(priced.title, "Климат");
  assert.deepEqual(priced.items.map(item => item.name), ["Сервис кондиционера"]);
  const mixed = prefillWorkOrderFromEstimate("Дата 10.02.2025\nДата 11.02.2025\nЗамена колодок 8 000", today);
  assert.equal(mixed.date, "");
  assert.equal(mixed.odometerKm, null);
  assert.equal(mixed.totalKopecks, 800000);
});

test("prefill drops discounts from the work list and keeps a passed file", () => {
  const file = new File(["estimate"], "estimate.pdf", { type: "application/pdf" });
  const draft = prefillWorkOrderFromEstimate("Замена колодок 8 000\nСкидка -500\nИтого 7 500", today, { file });
  assert.deepEqual(draft.items, [{ name: "Замена колодок", amountKopecks: 800000 }]);
  assert.equal(draft.totalKopecks, 750000);
  assert.equal(draft.file, file);
  assert.equal(prefillWorkOrderFromEstimate("   ", today).totalKopecks, null);
  assert.deepEqual(prefillWorkOrderFromEstimate("Итого 1000\nИтого 2000", today).items, []);
});

test("visit comment falls back to the service label and stays within the expense limit", () => {
  assert.equal(workOrderVisitComment("  "), "Визит на СТО");
  assert.equal(workOrderVisitComment(" СТО Север "), "СТО Север");
  assert.equal(workOrderVisitComment("А".repeat(600)).length, 500);
});

test("a foreign-currency payment cannot inherit a workshop estimate total or line prices", () => {
  const text = "Дата 10.02.2025\nЗамена масла 1800\nФильтр 1400\nИтого 3200 ₽";
  const prefill = prefillWorkOrderFromEstimate(text, today, { currency: "EUR" });
  assert.equal(prefill.totalKopecks, null);
  assert.deepEqual(prefill.items, []);
  assert.equal(prefill.date, "2025-02-10");
  assert.match(prefill.text, /Замена масла/);
});
