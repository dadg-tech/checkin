import assert from "node:assert/strict";
import { test } from "node:test";
import { compareEstimateTender, tenderTotal } from "./estimate-tender.ts";

function compare(...texts: string[]) {
  return compareEstimateTender(texts.map((text, index) => ({ id: String(index), label: `СТО ${index + 1}`, text })),
    [], [], "2026-12-17");
}

test("сопоставляет операции и оценивает доплату по более дорогим сметам", () => {
  const result = compare("Замена моторного масла 1000\nЗамена моторного масла 500\nСкидка 200",
    "Замена масла двигателя 2000\nРемень приводной 800",
    "Замена моторного масла 3000\nРемень приводной 950");
  assert.equal(result.cheapestOfferId, "0");
  assert.deepEqual(Object.values(result.rows[0]!.cells).map(cell => cell?.amountKopecks), [150_000, 200_000, 300_000]);
  assert.deepEqual(Object.values(result.rows[1]!.cells).map(cell => cell?.amountKopecks), [undefined, 80_000, 95_000]);
  assert.equal(result.rows[0]?.spreadKopecks, 150_000);
  assert.deepEqual(result.missingWarnings, [{
    offerId: "0", offerLabel: "СТО 1", missingLabels: ["Ремень приводной"], estimatedExtraKopecks: 80_000,
  }]);
  assert.match(result.questionsByOffer["0"]![0]!, /Ремень приводной/u);
  assert.match(result.questionsByOffer["2"]![0]!, /Что входит/u);
});

test("учитывает указанный итог и совпадение сумм", () => {
  const result = compare("Работа 1000\nИтого 2000", "Работа 2000");
  assert.equal(tenderTotal(result.offers[0]!.review), 200_000);
  assert.equal(result.cheapestOfferId, null);
  assert.deepEqual(result.missingWarnings, []);
});

test("отдельно показывает работу и пакет с материалами", () => {
  const result = compare("Замена масла без материалов 1000", "Замена масла с материалами 3000");
  assert.equal(result.rows.length, 2);
  assert.ok(result.rows.every(row => row.spreadKopecks === 0));
  assert.deepEqual(result.missingWarnings, []);
  assert.ok(result.questionsByOffer["1"]?.some(question => question.includes("детали отдельно")));
});

test("при неполной смете сохраняет диагностику, сравнение доступно после исправления", () => {
  const result = compare("Работа 1000", "цена по телефону");
  assert.ok(result.offers[1]?.review.warning);
  assert.equal(result.cheapestOfferId, null);
  assert.deepEqual(result.rows, []);
});

test("для отсутствующей работы учитывает одну цену при разных вариантах состава", () => {
  const result = compare("Развал-схождение 1000", "Замена ремня без материалов 1300", "Замена ремня с материалами 3000");
  assert.deepEqual(result.missingWarnings, [{
    offerId: "0", offerLabel: "СТО 1", missingLabels: ["Замена ремня без материалов"], estimatedExtraKopecks: 130_000,
  }]);
});

test("учитывает отрицательную скидку после двоеточия", () => {
  const result = compare("Работа 1000\nСкидка: -200", "Работа 900");
  assert.equal(tenderTotal(result.offers[0]!.review), 80_000);
  assert.equal(result.cheapestOfferId, "0");
});

test("сохраняет нулевой итог для сверки перед сравнением", () => {
  const result = compare("Работа 1000\nИтого 0", "Работа 900");
  assert.equal(tenderTotal(result.offers[0]!.review), 0);
  assert.equal(result.cheapestOfferId, null);
  assert.deepEqual(result.rows, []);
});

test("учитывает все варианты включения деталей при проверке доплаты", () => {
  for (const connector of ["и ", "+ ", "+"]) {
    for (const noun of ["запчасти", "материалы", "детали"]) {
      const result = compare("Замена ремня 1000", `Замена ремня ${connector}${noun} 3000`);
      assert.equal(result.rows.length, 2);
      assert.deepEqual(result.missingWarnings, []);
    }
  }
});

test("сохраняет количество и сравнивает цену за единицу в пределах одного состава", () => {
  const result = compare("Амортизатор 1 шт 5000", "Амортизатор 2 шт × 4500", "Амортизатор с материалами 2 шт × 7000");
  assert.equal(result.rows.length, 2);
  const [row, bundled] = result.rows;
  assert.equal(row?.label, "Амортизатор");
  assert.deepEqual(row?.cells, {
    0: { quantity: { unit: "шт", value: 1 }, amountKopecks: 500_000 },
    1: { quantity: { unit: "шт", value: 2 }, amountKopecks: 900_000 },
    2: null,
  });
  assert.equal(row?.unit, "шт");
  assert.equal(row?.spreadKopecks, 50_000);
  assert.equal(bundled?.spreadKopecks, 0);
  assert.match(result.questionsByOffer["0"]![0]!, /Что входит/u);
  assert.ok(result.questionsByOffer["1"]?.every(question => !question.startsWith("Что входит")));
});

test("суммирует количество одинаковых позиций одного предложения", () => {
  const result = compare("Амортизатор 1 × 5000\nАмортизатор 1 × 4000", "Амортизатор 2 × 4500");
  assert.equal(result.rows[0]?.cells["0"]?.quantity?.value, 2);
  assert.equal(result.rows[0]?.spreadKopecks, 0);
});

test("показывает позиции с разными единицами или неизвестным количеством без разброса цен", () => {
  for (const other of ["Амортизатор 2 ч × 4500", "Амортизатор 9000"]) {
    const result = compare("Амортизатор 1 шт × 5000", other);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0]?.spreadKopecks, 0);
    assert.equal(result.rows[0]?.minKopecks, null);
  }
});
