import assert from "node:assert/strict";
import test from "node:test";
import type { InstalledPart, Supply, VisitRevision, WorkOrderLine } from "@shared/types";
import { approvedEstimateBaseline, retainVisitDecisions, stockForWork, supplementWorks, visitWorksFromText } from "./visit-works.ts";
import { compareOrder } from "./work-order.ts";

const item = { id: 10, title: "Замена масла" };
const issue = { id: 15, title: "Скрип тормозов" };
const targets = { items: [item], issues: [issue], history: [] };

test("a revision retains decisions on unchanged, identifiable estimate lines", () => {
  const original = {
    text: "Filter 1400; Belt 2000",
    decisions: [{ line: 1, title: "Filter", status: "approved" }, { line: 2, title: "Belt", status: "deferred" }] as const,
  };
  const draft = { ...original, decisions: [...original.decisions] };
  assert.deepEqual(retainVisitDecisions(draft, "Labour 800\nFilter 1500; Belt 2000"), [
    { line: 3, title: "Belt", status: "deferred" },
  ]);
  assert.deepEqual(retainVisitDecisions(draft, "Filter 1400\nBelt 2000\nBelt 2000"), [draft.decisions[0]]);
});

const revision: VisitRevision = {
  text: "Диагностика 2000\nКолодки 4000\nИтого 6000",
  decisions: [
    { line: 1, title: "Диагностика", status: "approved" },
    { line: 2, title: "Колодки", status: "deferred" },
  ],
};

test("the baseline keeps approved lines, or the full revision when there are no decisions", () => {
  assert.equal(approvedEstimateBaseline({ ...revision, decisions: [] }), revision.text);
  assert.equal(approvedEstimateBaseline(revision), "Диагностика 2000");
  assert.equal(approvedEstimateBaseline({
    text: "Filter 1400; Belt 2000\nLabour 800",
    decisions: [{ line: 2, title: "Belt", status: "approved" }],
  }), "Belt 2000");
});

test("an all-deferred revision has a zero baseline and invoice rows are additions", () => {
  const baseline = approvedEstimateBaseline({
    ...revision,
    decisions: revision.decisions.map(decision => ({ ...decision, status: "deferred" })),
  }, revision.text);
  const comparison = compareOrder(baseline, "Диагностика 1800", 180_000);
  assert.equal(comparison.estimated, 0);
  assert.equal(comparison.difference, 180_000);
  assert.deepEqual(comparison.rows.map(({ before, after }) => [before?.name, after?.name]), [[undefined, "Диагностика"]]);
  assert.equal(compareOrder(baseline, "", 180_000).difference, 180_000);
  assert.equal(compareOrder(approvedEstimateBaseline(), "", 180_000).difference, null);
});

test("the saved revision compares against the same approved work as the editor", () => {
  const revisions: VisitRevision[] = JSON.parse(JSON.stringify([{ text: "Диагностика 1700", decisions: [] }, revision]));
  const invoice = "Диагностика 1800\nИтого 1800";
  const editor = compareOrder(approvedEstimateBaseline(revision), invoice, 180_000);
  const saved = compareOrder(approvedEstimateBaseline(revisions.at(-1), revision.text), invoice, 180_000);
  assert.deepEqual(saved, editor);
  assert.equal(saved.estimated, 200_000);
  assert.equal(saved.difference, -20_000);
  assert.deepEqual(saved.rows.map(({ before, after }) => [before?.name, after?.name]), [["Диагностика", "Диагностика"]]);
  assert.equal(approvedEstimateBaseline(undefined, revision.text), revision.text);
});

test("Для работ из бота оставляем исходные записи и однозначно сопоставленные дополнения", () => {
  const suggestions = visitWorksFromText("Замена масла 1000\nФильтр масляный MANN W712 800\nЗамена колодок 500", 230000,
    { ...targets, estimate: { maintenanceItemId: item.id, issueId: null } });
  const logs = [item, { id: 11, title: "Диагностика" }];
  assert.deepEqual(supplementWorks(logs, suggestions), [
    { serviceLogId: item.id, title: item.title, parts: suggestions[0]!.parts },
    { serviceLogId: 11, title: "Диагностика" },
  ]);
  assert.ok(supplementWorks([item, { id: 12, title: item.title }], suggestions).every(line => !line.parts));
});

test("Позиции наряда дают работы с исторической позицией детали и ровно одной привязкой к ТО", () => {
  const previous: InstalledPart = {
    id: "old", serviceLogId: 7, doneDate: "2026-06-01", odometerKm: 35000, expenseId: null,
    name: "Фильтр масляный", zone: "engine", sku: "AB01", amountKopecks: 190000, purchaseUrl: "",
  };
  const works = visitWorksFromText([
    "Замена масла 1800,50", "Масляный фильтр MANN W712/95 1199,50", "Замена колодок 6000", "Итого 9000",
  ].join("\n"), 900000, {
    ...targets, history: [previous], estimate: { maintenanceItemId: item.id, issueId: null },
  });
  assert.equal(works.length, 2);
  assert.equal(works[0]!.amountKopecks, 300000);
  assert.equal(works[0]!.maintenanceItemId, item.id);
  assert.deepEqual(works[0]!.parts, [
    { name: previous.name, zone: previous.zone, sku: "MANN W712/95", amountKopecks: 119950, purchaseUrl: "" },
  ]);
  assert.equal(works[1]!.amountKopecks, 600000);
  assert.equal(works[1]!.maintenanceItemId, undefined);
});

test("Скидка не создаёт работу, а итог платежа ограничивает суммы в журнале", () => {
  const works = visitWorksFromText("Снятие 1800\nУстановка 2000\nСкидка -400\nИтого 3400", 340000, targets);
  assert.deepEqual(works.map(work => work.title), ["Снятие", "Установка"]);
  assert.deepEqual(works.map(work => work.amountKopecks), [null, null]);
});

test("в цену замены дисков не подмешиваются колодки из другой строки того же узла", () => {
  const works = visitWorksFromText("Замена пары передних дисков без колодок 5000\nКолодки ATE 12345 3000", 800000, targets);
  assert.deepEqual(works.map(work => work.amountKopecks), [500000, 300000]);
  assert.equal(works[0]!.parts, undefined);
  assert.ok(works.every(work => work.priceBreakdown == null));
});

test("Одиночный артикул сохраняет название и цену, редактору не предлагается установка", () => {
  const owner = visitWorksFromText("Колодки AB-123 4400", 440000, targets);
  assert.deepEqual(owner[0]!.parts, [{ name: "Колодки", zone: "brakes", sku: "AB-123", amountKopecks: 440000, purchaseUrl: "" }]);
  const editor = visitWorksFromText("Колодки AB-123 4400", 440000, { ...targets, history: undefined });
  assert.equal(editor[0]!.parts, undefined);
  assert.equal(editor[0]!.title, "Колодки AB-123");
});

test("Из наряда подставляется только однозначная позиция, марка прошлой детали не переносится", () => {
  const left: InstalledPart = {
    id: "p", serviceLogId: 1, purchaseUrl: "", expenseId: null, doneDate: "2025-01-01",
    zone: "brakes", name: "Колодки", side: "left", axle: "rear", manufacturer: "Alpha",
    sku: "001-23", amountKopecks: null, odometerKm: 30000,
  };
  const parse = (history: InstalledPart[]) => visitWorksFromText("Колодки B-001 4400", 440000,
    { ...targets, history })[0]!.parts![0]!;
  const suggestion = parse([left]);
  assert.equal(suggestion.sku, "B-001");
  assert.equal(suggestion.manufacturer, undefined);
  assert.equal(suggestion.side, "left");
  assert.equal(suggestion.axle, "rear");
  assert.equal(parse([left, { ...left, side: "right" }]).side, undefined);
  assert.equal(parse([left, { ...left, axle: "front" }]).axle, undefined);
});

test("Сохранённая проблема предлагается один раз и только среди доступных записей", () => {
  const estimate = { maintenanceItemId: null, issueId: issue.id };
  assert.deepEqual(visitWorksFromText("", 1000, { ...targets, estimate }), [{ title: issue.title, issueId: issue.id }]);
  assert.deepEqual(visitWorksFromText("", 1000, { ...targets, issues: [], estimate }), [{ title: "" }]);
  const ambiguous = visitWorksFromText("Скрип тормозов 100\nСкрип тормозов 120", 22000, { ...targets, estimate });
  assert.ok(ambiguous.every(work => !work.issueId));
  const noEstimate = visitWorksFromText("Замена масла 1800", 180000, targets);
  assert.equal(noEstimate[0]!.maintenanceItemId, undefined);
});

test("При повторном выборе партии доступный остаток исключает списания в других работах", () => {
  const lot: Supply = {
    id: 3, quantity: 4000, unit: "ml", name: "Масло", location: "garage", purchaseDate: "2026-06-01", expenseId: null,
  };
  const works: WorkOrderLine[] = [2300, 1500, 300].map(quantity => ({ title: "Замена", supplies: [{ supplyId: lot.id, quantity }] }));
  assert.equal(stockForWork([lot], works, 0)[0]!.quantity, 2200);
  assert.equal(stockForWork([lot], works, 1)[0]!.quantity, 1400);
  assert.equal(stockForWork([lot], works, 2)[0]!.quantity, 200);
  assert.equal(lot.quantity, 4000);
});
