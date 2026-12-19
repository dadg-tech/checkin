import assert from "node:assert/strict";
import test from "node:test";
import { readLastOrder } from "./last-order.ts";
import { visitWorksFromText } from "./visit-works.ts";

const today = "2026-03-01";

test("отличает дату оплаты от суммы и не выдаёт неполный список работ за платёж", () => {
  const raw = "Дата 10.02.2025\nОплачено 5000\nЗамена масла 2000\nФильтр 2000";
  assert.equal(readLastOrder(raw, today).amountKopecks, 500000);
  assert.equal(readLastOrder(raw + "\nИтого 4000", today).amountKopecks, null);
  assert.equal(readLastOrder(raw + "\nИтого 5 000 ₽", today).amountKopecks, 500000);
  assert.equal(readLastOrder(raw + "\nОплачено 3000", today).amountKopecks, null);
  const draft = readLastOrder("Оплачено 10.02.2025\nОплачено: 1 800,50 руб.", today);
  assert.equal(draft.amountKopecks, 180050);
  assert.equal(draft.date, "2025-02-10");
});

test("последний наряд выделяет дату, пробег и сумму отдельно от оплаченных работ", () => {
  const draft = readLastOrder([
    "Заказ-наряд № 0412 от 8.2.2025",
    "Дата оплаты: 2025-02-08",
    "Одометр 85\u00a0630",
    "Замена масла 1 800",
    "Диагностика 900,50",
    "Итого 2 700,50",
  ].join("\n"), today);
  assert.equal(draft.date, "2025-02-08");
  assert.equal(draft.odometerKm, 85630);
  assert.equal(draft.amountKopecks, 270050);
  const works = visitWorksFromText(draft.text, draft.amountKopecks, { items: [], issues: [] });
  assert.deepEqual(works.map(work => work.title), ["Замена масла", "Диагностика"]);
});

test("не выбирает случайный пробег, дату или сумму из противоречивых строк", () => {
  const draft = readLastOrder("Дата 10.02.2025\nДата 11.02.2025\nПробег 21000\nПробег 52000\nИтого 5000\nИтого 7000", today);
  assert.equal(draft.date, "");
  assert.equal(draft.odometerKm, null);
  assert.equal(draft.amountKopecks, null);
  for (const date of ["Дата 29.02.2025", "Дата 01.01.2027", "Гарантия до 20.02.2026", "Артикул 01.02.2025"]) {
    assert.equal(readLastOrder(date, today).date, "");
  }
  for (const km of ["Пробег 0", "Пробег -200", "Пробег 10000000", "Пробег 800,5", "Пробег 94000 миль", "Пробег до замены 10000 км"]) {
    assert.equal(readLastOrder(km, today).odometerKm, null);
  }
});

test("считает сумму из понятных строк с учётом скидки, оставляет ручной ввод при пропусках", () => {
  const draft = readLastOrder("Дата 2024-02-29 Пробег, км: 154 310;Работа 1 000;Скидка 150", today);
  assert.equal(draft.date, "2024-02-29");
  assert.equal(draft.odometerKm, 154310);
  assert.equal(draft.amountKopecks, 85000);
  assert.equal(readLastOrder("Работа 1 000\nМатериалы неразборчиво", today).amountKopecks, null);
  assert.equal(readLastOrder("", today).amountKopecks, null);
});

test("a foreign ledger keeps date and mileage but requires its own payment amount", () => {
  for (const price of ["Оплачено 5000 ₽", "Оплачено 5000 руб.", "Итого 5000", "Замена масла 5000"]) {
    const text = "Дата 10.02.2025\nПробег 50000 км\n" + price;
    assert.equal(readLastOrder(text, today, "RUB").amountKopecks, 500000);
    const draft = readLastOrder(text, today, "EUR");
    assert.equal(draft.amountKopecks, null);
    assert.equal(draft.date, "2025-02-10");
    assert.equal(draft.odometerKm, 50000);
  }
});
