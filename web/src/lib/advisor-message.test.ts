import assert from "node:assert/strict";
import test from "node:test";
import type { Warranty } from "@shared/types";
import { formatAdvisorMessage } from "./advisor-message.ts";
import { checkEstimate } from "./estimate.ts";

const today = "2026-12-16";
const brake = {
  id: 7, kind: "service" as const, title: "Замена тормозной жидкости",
  doneDate: "2026-08-16", odometerKm: 80100, amountKopecks: 180000,
};
const oil = { ...brake, id: 8, title: "Замена масла", doneDate: "2026-01-16", odometerKm: 72000 };
const warranty: Warranty = {
  id: "warranty-pads", serviceLogId: 9, title: "Передние колодки",
  startDate: "2026-09-10", endDate: "2027-09-10", months: 12, startKm: 79000, endKm: 89000,
  distanceKm: 10000, estimatedDate: null, attachmentCount: 0, expired: false, dueSoon: false,
};

function message(text: string, extra?: { logs?: typeof brake[]; warranties?: Warranty[]; car?: { name: string; spec?: string; odometerKm?: number | null } }) {
  const review = checkEstimate(text, extra?.logs ?? [brake, oil], extra?.warranties ?? [], today);
  return formatAdvisorMessage({
    car: extra?.car ?? { name: "BMW 320d", spec: "2.0d", odometerKm: 84200 },
    review,
    today,
  });
}

test("advisor message names the car, the jobs and a recent repeat", () => {
  const text = message("Замена тормозной жидкости 2 400\nЗамена масла 3 200");
  assert.match(text, /^BMW 320d, 2\.0d\nПробег 84 200 км/);
  assert.match(text, /Добрый день!/);
  assert.match(text, /• Замена тормозной жидкости — 2 400 ₽/);
  assert.match(text, /• Замена масла — 3 200 ₽/);
  assert.match(text, /Итого 5 600 ₽/);
  assert.match(text, /Замена тормозной жидкости — меняли 4 мес\. назад, 80 100 км — повторно не нужно/);
  assert.match(text, /Замена масла — меняли 11 мес\. назад, 72 000 км/);
  assert.doesNotMatch(text, /Замена масла — меняли 11 мес\. назад.*повторно не нужно/);
  assert.doesNotMatch(text, /VIN|вин|гос/i);
});

test("advisor message keeps warranties that cover a listed job and skips expired ones", () => {
  const text = message("Замена передних колодок 3 200\nЗамена задних колодок 3 100", {
    logs: [],
    warranties: [warranty, { ...warranty, id: "old", title: "Задние колодки", expired: true }],
  });
  assert.match(text, /Ещё действует гарантия:\n• «Передние колодки» до 10 сен 2027 или до 89 000 км/);
  assert.doesNotMatch(text, /Задние колодки» до/);
  assert.doesNotMatch(text, /По журналу/);
});

test("advisor message omits plate, VIN and an unknown odometer", () => {
  const text = message("Диагностика подвески 1 500", {
    logs: [],
    car: { name: "BMW 320d А 123 ВС 77", spec: "WBAXX12030P123456", odometerKm: 0 },
  });
  assert.match(text, /^BMW 320d\n\nДобрый день!/);
  assert.doesNotMatch(text, /123|WBA|Пробег/);
});

test("advisor message asks about a bad total and does not repeat one history line", () => {
  const text = message("Замена тормозной жидкости 2 400\nТормозная жидкость 900\nИтого 4 000");
  assert.match(text, /Что объясняет разницу между суммой позиций и итогом\?/);
  assert.equal(text.split("повторно не нужно").length - 1, 1);
});

test("advisor message is empty when the estimate has no priced jobs and no questions", () => {
  assert.equal(message("Смета без цен\nПробег 10 000"), "");
  assert.equal(formatAdvisorMessage({
    car: { name: "BMW", spec: "320d" },
    review: { rows: [], totalKopecks: 0, quotedKopecks: null, skipped: [1] },
    today,
  }), "");
});
