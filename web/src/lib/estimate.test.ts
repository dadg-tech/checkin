import assert from "node:assert/strict";
import test from "node:test";
import type { Warranty } from "@shared/types";
import { checkEstimate, estimateFindings, estimatePrices, formatEstimateReview, mechanicQuestions, medianDeviation } from "./estimate.ts";
import fixtures from "../../../shared/estimate.fixture.json" with { type: "json" };
import { includesBrakePads, matchOperation, operations, suggestOperation } from "./operations.ts";

const today = "2026-12-12";
const work = {
  id: 82, kind: "service", title: "Замена масла", doneDate: "2026-10-10",
  odometerKm: 65000, amountKopecks: 150050,
} as const;
const warranty: Warranty = {
  id: "warranty-1", serviceLogId: 83, title: "Передние колодки",
  startDate: "2026-09-10", endDate: "2027-09-10", months: 12, startKm: 65100, endKm: 75100,
  distanceKm: 10000, estimatedDate: null, attachmentCount: 1, expired: false, dueSoon: false,
};

test("estimate keeps kopecks, discounts, decimal quantities and explicit row totals", () => {
  const review = checkEstimate([
    "1. Замена масла — 1 800 ₽",
    "Масло 4,5 л × 901,21 руб.",
    "Фильтр 2x500 = 950",
    "Скидка -200",
    "Итого к оплате: 6 604,45 ₽",
  ].join("\n"), [], [], today);
  assert.deepEqual(review.rows.map(x => x.amountKopecks), [180000, 405545, 95000, -20000]);
  assert.equal(review.rows[2]?.calculatedKopecks, 100000);
  assert.equal(review.quotedKopecks, 660445);
  assert.equal(review.totalKopecks, 660545);
  assert.match(formatEstimateReview(review), /Разница −1/);
  assert.match(formatEstimateReview(review), /Количество × цена/);
});

test("estimate flags repeats without merging parts and labor, front and rear, or oil types", () => {
  const review = checkEstimate(
    "ЗАМЕНА масла 1900; Масло 6000; Замена масла 2000; Замена масла АКПП 7000; Передние колодки 100; Задние колодки 200",
    [work, { ...work, doneDate: "2025-01-01" }, { ...work, doneDate: "2027-01-01" }, { ...work, kind: "document" }],
    [], today,
  );
  assert.deepEqual(review.rows.map(row => row.duplicateOf ?? null), [null, null, 1, null, null, null]);
  assert.equal(review.rows[0]?.previous?.doneDate, work.doneDate);
  assert.equal(review.rows[0]?.recent, true);
  assert.equal(review.rows[3]?.previous, undefined);
  const summary = formatEstimateReview(review);
  assert.match(summary, /Дороже на 399,50/);
  assert.match(summary, /со строкой 1/);
  assert.doesNotMatch(summary, /Задние колодки/);
});

test("estimate compares only current warranties and preserves the exact part number order", () => {
  const review = checkEstimate(
    "Замена передних колодок 3200\nЗамена задних колодок 3100\nКолодки 123-AB 4500\nКолодки AB-123 4400",
    [], [warranty, { ...warranty, title: "Задние колодки", expired: true }, { ...warranty, title: "Задние колодки", startDate: "2027-01-01" }], today,
    [{ name: "Колодки", sku: "123AB", doneDate: "2026-07-14", amountKopecks: 400000 }],
  );
  assert.equal(review.rows[0]?.warranty?.id, warranty.id);
  assert.match(estimateFindings(review.rows[0]!).join(" "), /гарантии/);
  assert.equal(review.rows[1]?.warranty, undefined);
  assert.equal(review.rows[2]?.part?.sku, "123AB");
  assert.equal(review.rows[3]?.part, undefined);
});

test("Смета различает одинаковые артикулы разных производителей", () => {
  const first = { name: "Колодки", manufacturer: "Alpha", sku: "001-AB", doneDate: "2026-07-14", amountKopecks: 400000 };
  const second = { ...first, manufacturer: "Beta", doneDate: "2026-11-14" };
  const review = checkEstimate([
    "Колодки 001-AB 4500", "Колодки Alpha 001AB 4400", "Колодки BETA 001-AB 4600", "Колодки Gamma 001AB 4700",
  ].join("\n"), [], [], today, [first, second]);
  assert.deepEqual(review.rows.map(row => row.part), [undefined, first, second, undefined]);
  assert.match(estimateFindings(review.rows[1]!).join(" "), /Alpha 001-AB/);
});

test("estimate never adds totals, headers, IDs or malformed lines as purchases", () => {
  const review = checkEstimate("Смета № 312\nПробег 65 500\nНДС 200\nРемонт 3 000\nДеталь\nИтого 3000\nИтого 3100", [], [], today);
  assert.equal(review.totalKopecks, 300000);
  assert.equal(review.quotedKopecks, null);
  assert.match(review.warning!, /Несколько/);
  assert.deepEqual(review.skipped, [1, 2, 3, 5]);
  assert.ok(checkEstimate("Ремонт без суммы", [], [], today).warning);
  assert.ok(checkEstimate("Замена 1000\n".repeat(101), [], [], today).warning);
  assert.ok(checkEstimate("x".repeat(20001), [], [], today).warning);
});

test("estimate keeps comma decimals apart from list separators and ignores subtotals", () => {
  const review = checkEstimate("Работы по ремонту 2000, Фильтр 500,45\nПодытог 2500,45\nСкидка -100\nСумма со скидкой 2400,45", [], [], today);
  assert.equal(review.totalKopecks, 240045);
  assert.equal(review.quotedKopecks, 240045);
  assert.deepEqual(review.skipped, [3]);
});

test("estimate distinguishes printed columns from a grouped unit price and asks to verify ambiguous rows", () => {
  const review = checkEstimate([
    "Фильтр 2 x 500 950",
    "Работа 1 x 500 500",
    "Диагностика 2 × 1 200",
    "Материал 2 x 500 1 000",
    "Итого 4850",
  ].join("\n"), [], [], today);
  assert.deepEqual(review.rows.map(row => row.amountKopecks), [95000, 50000, 240000, 100000]);
  assert.equal(review.totalKopecks, review.quotedKopecks);
  assert.equal(review.rows[0]?.calculatedKopecks, 100000);
  assert.match(estimateFindings(review.rows[0]!).join(" "), /Количество × цена/);
  assert.doesNotMatch(estimateFindings(review.rows[1]!).join(" "), /Количество × цена/);
  assert.match(estimateFindings(review.rows[1]!).join(" "), /Сверьте с оригиналом/);
  assert.equal(review.rows[2]?.inferredColumns, undefined);
});

test("estimate ignores order numbers and phone fields in OCR output", () => {
  const review = checkEstimate("Заказ № 12345\nТел. 8 923 123 22 22\nЗаказ-наряд 52645\nФильтр 800", [], [], today);
  assert.equal(review.totalKopecks, 80000);
  assert.deepEqual(review.skipped, [1, 2, 3]);
  assert.doesNotMatch(formatEstimateReview(review), /12345|923|52645/);
});

test("estimate retains SKU order for duplicates and joins multiword SKUs at whole-token boundaries", () => {
  const part = { name: "Колодки", sku: "ATE 12345", doneDate: "2026-07-14", amountKopecks: 400000 };
  const review = checkEstimate([
    "Колодки AB-123 4400",
    "Колодки 123-AB 4500",
    "Колодки AB-123 4400",
    "Колодки ATE 12345 4500",
    "Колодки XATE 12345 4500",
    "Колодки ATE 123456 4500",
    "Колодки ATE-12345-A 4500",
  ].join("\n"), [], [], today, [part]);
  assert.deepEqual(review.rows.map(row => row.duplicateOf ?? null), [null, null, 1, null, null, null, null]);
  assert.deepEqual(review.rows.map(row => row.part?.sku ?? null), [null, null, null, part.sku, null, null, null]);
});

for (const fixture of fixtures) {
  test("Единый разбор в Telegram и Mini App · " + fixture.name, () => {
    const { quotedLine: _quotedLine, rows, ...actual } = checkEstimate(fixture.text, [], [], today);
    const sharedRows = rows.map(({ markupFlags: _markupFlags, ...row }) => row);
    assert.deepEqual(JSON.parse(JSON.stringify({ ...actual, rows: sharedRows })), fixture.expected);
  });
}

test("словарь операций сохраняет ось, тип жидкости и отличает деталь от работы", () => {
  for (const { code, title } of operations) assert.equal(suggestOperation(title), code);
  assert.equal(suggestOperation("ЗАМЕНА масла  ДВС"), "engine_oil");
  assert.equal(suggestOperation("Замена передних колодок"), "front_pads");
  assert.equal(suggestOperation("Замена задних колодок"), "rear_pads");
  assert.equal(suggestOperation("Замена масла АКПП"), "atf");
  assert.notEqual(suggestOperation("Замена масла АКПП"), "engine_oil");
  for (const title of ["Колодки", "Замена колодок", "Масло ДВС", "Замена масла и свечей", "Диагностика подвески", "Очиститель тормозов", "Снятие/установка защиты"]) {
    assert.equal(suggestOperation(title), undefined, title);
  }
});

test("диски требуют ось, пару и состав, замена ОЖ не включает промывку и долив", () => {
  for (const [title, code] of [
    ["ЗАМЕНА пары передних дисков — без колодок", "front_discs"],
    ["Замена 2 передних тормозных дисков без колодок", "front_discs"],
    ["Замена задних дисков (2 шт.) без колодок", "rear_discs"],
    ["Замена пары задних тормозных дисков без замены колодок", "rear_discs"],
    ["Замена антифриза", "coolant"], ["Замена ОЖ", "coolant"], ["Полная замена охлаждающей жидкости", "coolant"],
  ] as const) {
    assert.deepEqual(matchOperation(title), { code, withMaterials: undefined });
    assert.deepEqual(matchOperation(title + " (с материалами)"), { code, withMaterials: true });
    assert.deepEqual(matchOperation(title + " — только работа"), { code, withMaterials: false });
    assert.equal(includesBrakePads(title), false);
  }
  for (const title of [
    "Диски + колодки", "Передние диски", "Замена дисков", "Замена передних тормозных дисков",
    "Замена передних дисков без колодок", "Замена пары дисков без колодок", "Замена одного заднего диска",
    "Замена пары передних дисков и колодок", "Замена пары задних дисков без колодок + проточка",
    "Замена пары передних и задних дисков без колодок", "Долив антифриза", "Замена ОЖ с промывкой",
    "Антифриз", "Промывка системы охлаждения", "Замена жидкости", "Замена ОЖ и ТЖ",
  ]) {
    assert.equal(suggestOperation(title + " с материалами"), undefined, title);
  }
  assert.ok(includesBrakePads("Диски + колодки"));
  const rows = checkEstimate("Замена антифриза 2 × 3500\nЗамена ОЖ 1 ч x 1000 = 1000", [], [], today).rows;
  assert.deepEqual(rows.map(row => suggestOperation(row.name)), [undefined, undefined]);
});

test("сравниваем строку по её составу и медиане итога независимо от остальных позиций", () => {
  const labor = { lowKopecks: 1000000, medianKopecks: 1000000, highKopecks: 2000000 };
  const kit = { operation: "front_discs", city: "", withMaterials: true, owners: 10, labor,
    materials: { lowKopecks: 5130000, medianKopecks: 5350000, highKopecks: 5580000 },
    total: { lowKopecks: 6530000, medianKopecks: 6750000, highKopecks: 6980000 } };
  const local = { ...kit, city: "Уфа", withMaterials: false, total: labor };
  const report = { variant: "G30/520I/B48", city: "Уфа", cities: [], from: "2025-12-01", to: "2026-11-30",
    prices: [kit, local, { ...kit, city: "Москва" }, { ...kit, operation: "rear_discs" }] };
  const title = "Замена пары передних дисков без колодок";
  for (const extra of ["", "\nЗамена ОЖ 15000\nИтого 100000"]) {
    const row = checkEstimate(title + " с материалами 85 000" + extra, [], [], today).rows[0]!;
    const prices = estimatePrices(report, row.name);
    assert.deepEqual(prices, [kit]);
    assert.equal(medianDeviation(row.amountKopecks, prices[0]!.total.medianKopecks), "+26%");
  }
  assert.deepEqual(estimatePrices(report, title), [local, kit]);
  assert.deepEqual(estimatePrices(report, title, false), [local]);
  assert.deepEqual(estimatePrices(report, title + " без материалов"), [local]);
  assert.deepEqual(estimatePrices({ ...report, prices: [local] }, title, true), []);
  assert.deepEqual(estimatePrices({ ...report, prices: [{ ...kit, owners: 9 }] }, title, true), []);
  assert.equal(medianDeviation(123, 0), undefined);
  assert.equal(medianDeviation(8000, 10000), "−20%");
  assert.equal(medianDeviation(10000, 10000), "0%");
});

test("вопросы мастеру учитывают повторы, гарантию и арифметику без передачи текста документа", () => {
  const review = checkEstimate(
    "Клиент ИВАНОВ\nЗамена моторного масла 1000\nЗамена масла 1000\nИтого 2500",
    [work], [{ ...warranty, serviceLogId: work.id, title: "Наряд № 37448" }], today);
  const questions = mechanicQuestions(review).join(" ");
  assert.match(questions, /разницу/);
  assert.match(questions, /повторить/);
  assert.match(questions, /гарантии/);
  assert.match(questions, /позиции 2 и 3/);
  assert.doesNotMatch(questions, /ИВАНОВ|37448/);
  assert.deepEqual(mechanicQuestions(checkEstimate("нет цены", [], [], today)), []);
});

test("находит гарантию на весь визит по названию из наряда и по подтверждённой операции", () => {
  const custom = { ...work, title: "Сервис по регламенту", operation: "engine_oil", expenseId: 55 };
  const { serviceLogId, ...terms } = warranty;
  const visit = { ...terms, title: "Заказ-наряд от 10.10.2026", expenseId: custom.expenseId };
  const review = checkEstimate("Замена масла 1200\nСервис по регламенту 1500", [custom], [visit], today);
  assert.deepEqual(review.rows.map(row => row.warranty), [visit, visit]);
  assert.equal(checkEstimate("Замена масла 1200", [custom], [{ ...visit, expenseId: 56 }], today).rows[0]?.warranty, undefined);
});

test("ориентиры клуба подбираются отдельно для работы и комплекта, местным данным отдаётся приоритет", () => {
  const range = { lowKopecks: 150000, medianKopecks: 210000, highKopecks: 260000 };
  const all = { operation: "engine_oil", owners: 20, city: "", withMaterials: false, labor: range, materials: range, total: range };
  const local = { ...all, city: "Казань", owners: 10 };
  const kit = { ...all, withMaterials: true };
  const report = { variant: "G28/320LI/B48", city: "Казань", cities: [], from: "2025-12-01", to: "2026-11-30",
    prices: [all, kit, local, { ...kit, city: "Москва" }] };
  assert.deepEqual(estimatePrices(report, "Замена масла"), [local, kit]);
  assert.deepEqual(estimatePrices(report, "Замена масла АКПП"), []);
  assert.deepEqual(estimatePrices({ ...report, variant: "" }, "Замена масла"), []);
  const quote = checkEstimate("Замена масла 3000", [], [], today);
  assert.match(mechanicQuestions(quote, report).join(" "), /Строка 1. Какие дополнительные/);
  assert.doesNotMatch(mechanicQuestions(quote, { ...report, prices: [local] }).join(" "), /дополнительные/);
  assert.doesNotMatch(mechanicQuestions(checkEstimate("Замена масла 2600", [], [], today), report).join(" "), /дополнительные/);
});

test("an explicitly RUB quote cannot be displayed as a foreign ledger amount", () => {
  for (const suffix of ["₽", "руб.", "RUB", "рублей"]) {
    const review = checkEstimate("Замена масла — 2000 " + suffix, [], [], today, [], "EUR");
    assert.ok(review.warning);
    assert.equal(review.rows.length, 0);
    assert.equal(review.totalKopecks, 0);
  }
});
