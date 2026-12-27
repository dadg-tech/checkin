import assert from "node:assert/strict";
import test from "node:test";
import type { InstalledPart } from "@shared/types";
import { compareOrder, parseOrder, suggestPart, suggestWork, suggestZone } from "./work-order.ts";

test("сверка различает изменение цены, добавление, снятие и уменьшение скидки", () => {
  const diff = compareOrder(
    "Замена масла 1800\nПередние колодки 2400\nСкидка 100\nИтого 4100",
    "замена МАСЛА 1900,50\nЗадние колодки 2450\nСкидка 50\nИтого 4300,50",
    440050,
  );
  assert.equal(diff.estimated, 410000);
  assert.equal(diff.ordered, 430050);
  assert.equal(diff.difference, 20050);
  assert.equal(diff.paymentDifference, 10000);
  assert.deepEqual(diff.rows.map(({ before, after, delta }) => [before?.name, after?.name, delta]), [
    ["Замена масла", "замена МАСЛА", 10050],
    [undefined, "Задние колодки", 245000],
    ["Скидка", "Скидка", 5000],
    ["Передние колодки", undefined, -240000],
  ]);
});

test("повторные строки сравниваются по сумме с номерами строк, монтаж и запчасть раздельно", () => {
  const result = compareOrder(
    "Фильтр масляный 200\nЗамена масляного фильтра 800\nМасляный фильтр 400",
    "Масляный фильтр 400\nФильтр масляный 200\nМасляный фильтр 200", null,
  );
  assert.equal(result.difference, -60000);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0]?.delta, 20000);
  assert.deepEqual(result.rows[0]?.before?.lines, [1, 3]);
  assert.deepEqual(result.rows[0]?.after?.lines, [1, 2, 3]);
  assert.equal(result.rows[1]?.delta, -80000);
});

test("сопоставление допускает единственное уточнение артикула, но разделяет разные артикулы", () => {
  const estimate = "Масляный фильтр 1500";
  const order = "Фильтр масляный MANN HU 816 x 1700";
  const { rows } = compareOrder(estimate, order, null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.delta, 20000);
  assert.equal(compareOrder(estimate + "\nМасляный фильтр ATE 15432 1300", order, null).rows.length, 3);
  assert.equal(compareOrder("Фильтр AB-123 1000", "Фильтр 123-AB 1200", null).rows.length, 2);
});

test("платёж без разбора или только итог сверяются без выдуманных изменений состава", () => {
  const estimate = "Диагностика 1500\nИтого 1400";
  const withoutOrder = compareOrder(estimate, "", 130000);
  assert.equal(withoutOrder.estimated, 140000);
  assert.equal(withoutOrder.difference, -10000);
  assert.equal(withoutOrder.paymentDifference, null);
  assert.deepEqual(withoutOrder.rows, []);
  const totalOnly = compareOrder(estimate, "Итого 1550", 150000);
  assert.equal(totalOnly.difference, 15000);
  assert.equal(totalOnly.paymentDifference, -5000);
  assert.deepEqual(totalOnly.rows, []);
  assert.equal(compareOrder("", "Фильтр 1700", 170000).difference, null);
});

test("не выбирает произвольный итог при нескольких суммах и сохраняет предупреждения разбора", () => {
  const diff = compareOrder("Фильтр 500", "СТО\nФильтр 2 x 500 950\nИтого 950\nИтого 1000", 95000);
  assert.equal(diff.ordered, null);
  assert.equal(diff.difference, 45000);
  assert.deepEqual(diff.order?.skipped, [1]);
  assert.match(diff.order?.warning ?? "", /Несколько/);
  assert.equal(diff.order?.rows[0]?.inferredColumns, true);
  assert.equal(diff.order?.rows[0]?.calculatedKopecks, 100000);
});

test("equal totals are provisional when a document has unreadable or inferred lines", () => {
  assert.equal(compareOrder("Filter 950", "Filter 950", 95000).provisional, false);
  for (const estimate of ["Filter 950\nUnreadable item", "Filter 2 x 500 950"]) {
    const comparison = compareOrder(estimate, "Filter 950", 95000);
    assert.equal(comparison.difference, 0);
    assert.equal(comparison.provisional, true);
  }
});

test("arithmetic uncertainty in a printed quote or invoice total is carried into the comparison", () => {
  for (const [amount, total] of [[950, "Total 2 x 500 950"], [800, "Total 2 x 400 800"], [950, "Total 2 x 500 | 950"]] as const) {
    const item = `Filter ${amount}`;
    const plain = `${item}\nTotal ${amount}`;
    const uncertain = `${item}\n${total}`;
    assert.equal(compareOrder(plain, plain, amount * 100).provisional, false);
    const quote = compareOrder(uncertain, plain, amount * 100);
    assert.equal(quote.estimate?.quotedArithmeticLine, 2);
    assert.equal(quote.difference, 0);
    assert.equal(quote.provisional, true);
    const invoice = compareOrder(plain, uncertain, amount * 100);
    assert.equal(invoice.order?.quotedArithmeticLine, 2);
    assert.equal(invoice.difference, 0);
    assert.equal(invoice.provisional, true);
  }
});

test("подбор дела сохраняет тип работ, систему и ось, неоднозначный выбор остаётся пользователю", () => {
  const items = [{ id: 1, title: "Моторное масло" }, { id: 2, title: "Замена масла АКПП" }, { id: 3, title: "Передние колодки" }];
  assert.equal(suggestWork("Замена моторного масла", items), 1);
  assert.equal(suggestWork("Диагностика моторного масла", items), undefined);
  assert.equal(suggestWork("Замена масла", items), undefined);
  assert.equal(suggestWork("Замена передних колодок", items), 3);
  assert.equal(suggestWork("Замена задних колодок", items), undefined);
  assert.equal(suggestWork("Замена передних колодок", [...items, { id: 4, title: "Колодки передние" }]), undefined);
  assert.equal(suggestZone("Замена масляного фильтра АКПП"), "transmission");
  assert.equal(suggestZone("Замена рычага задней подвески"), "rear");
  assert.equal(suggestZone("Осмотр"), undefined);
});

test("подбор артикула сохраняет название из истории при смене марки и различает узлы", () => {
  const previous: InstalledPart = {
    id: "p", serviceLogId: 1, purchaseUrl: "", expenseId: null, doneDate: "2025-01-01",
    zone: "brakes", name: "Передние  колодки", sku: "TRW 555", amountKopecks: null, odometerKm: 30000,
  };
  const part = (title: string) => suggestPart(parseOrder(title + " 4200").rows[0]!, [previous]);
  assert.deepEqual(part("Колодки передние (арт. ATE 12345)"), { name: "Передние колодки", sku: "ATE 12345", zone: "brakes" });
  assert.deepEqual(part("Задние колодки ATE 12345"), { name: "Задние колодки", sku: "ATE 12345", zone: "brakes" });
  assert.deepEqual(part("Масляный фильтр MANN W811/80"), { name: "Масляный фильтр", sku: "MANN W811/80", zone: "engine" });
  assert.deepEqual(part("Масляный фильтр MANN HU 816 x"), { name: "Масляный фильтр", sku: "MANN HU 816 x", zone: "engine" });
  assert.equal(part("Фильтр арт. Test  AB 001/x")?.sku, "Test  AB 001/x");
  assert.equal(part("Фильтр Test  AB 001/x")?.sku, "Test  AB 001/x");
  assert.equal(part("Масло 5W-30"), null);
  assert.equal(part("Моторное масло SHELL 5W-30"), null);
  assert.equal(part("Шина 205/65R15"), null);
  assert.equal(part("Замена фильтра MANN W811/80"), null);
  assert.equal(part("ТО-2"), null);
  assert.equal(part("Ремонт подвески"), null);
});
