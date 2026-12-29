import assert from "node:assert/strict";
import test from "node:test";
import type { Expense } from "@shared/types";
import { unzipSync } from "fflate";
import { buildExpensesCsv, buildExpensesXlsx, buildExpensesXlsxAsync, neutralizeSpreadsheetFormula } from "./expenses-export.ts";

function expense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: 1,
    date: "2026-03-08",
    datePrecision: "day",
    category: "fuel",
    subcategory: "АЗС Лукойл",
    amountKopecks: 320050,
    liters: 42.5,
    odometerKm: 123456,
    isFullTank: true,
    missedPrevious: false,
    comment: "95 бензин",
    source: "manual",
    attachmentCount: 0,
    createdAt: "2026-03-08T10:00:00Z",
    updatedAt: "2026-03-08T10:00:00Z",
    ...overrides,
  };
}

function csvLines(text: string): string[] {
  return text.replace(/^\uFEFF/, "").trimEnd().split("\r\n");
}

function csvCells(line: string): string[] {
  const cells: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        value += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === "," && !quoted) {
      cells.push(value);
      value = "";
    } else {
      value += ch;
    }
  }
  cells.push(value);
  return cells;
}

test("CSV export includes Russian category, combined description, numeric rubles and optional fields", () => {
  const csv = buildExpensesCsv([
    expense(),
    expense({
      id: 2,
      date: "2026-02-01",
      datePrecision: "month",
      category: "wash",
      subcategory: "",
      comment: "Комплексная мойка",
      amountKopecks: 90000,
      liters: null,
      odometerKm: null,
      isRefund: true,
      refundReason: "Скидка",
    }),
  ]);
  const lines = csvLines(csv);
  assert.equal(lines.length, 3);
  assert.deepEqual(csvCells(lines[0]!), ["Дата", "Категория", "Описание", "Сумма, ₽", "Литры", "Пробег, км", "Возврат"]);
  assert.deepEqual(csvCells(lines[1]!), ["2026-03-08", "Топливо", "АЗС Лукойл · 95 бензин", "3200.50", "42.5", "123456", ""]);
  assert.deepEqual(csvCells(lines[2]!), ["2026-02", "Мойка", "Комплексная мойка", "900.00", "", "", "Возврат: Скидка"]);
});

test("empty expense list still exports headers", () => {
  const lines = csvLines(buildExpensesCsv([]));
  assert.equal(lines.length, 1);
  assert.deepEqual(csvCells(lines[0]!), ["Дата", "Категория", "Описание", "Сумма, ₽", "Литры", "Пробег, км", "Возврат"]);

  const files = unzipSync(buildExpensesXlsx([]));
  const sheet = new TextDecoder().decode(files["xl/worksheets/sheet1.xml"]);
  assert.match(sheet, /<dimension ref="A1:G1"\/>/);
  assert.equal((sheet.match(/<row /g) ?? []).length, 1);
});

test("spreadsheet formula prefixes are neutralized in CSV and XLSX", () => {
  for (const prefix of ["=", "+", "-", "@", "\t", "\r"]) {
    assert.equal(neutralizeSpreadsheetFormula(`${prefix}команда`), `'${prefix}команда`);
  }
  assert.equal(neutralizeSpreadsheetFormula("обычный текст"), "обычный текст");

  const csv = csvLines(buildExpensesCsv([
    expense({ subcategory: "", comment: "=HYPERLINK(\"https://evil.test\")" }),
    expense({ id: 2, subcategory: "", comment: "@SUM(A1:A2)", amountKopecks: -10000 }),
  ]));
  assert.equal(csvCells(csv[1]!)[2], "'=HYPERLINK(\"https://evil.test\")");
  assert.equal(csvCells(csv[2]!)[2], "'@SUM(A1:A2)");
  assert.equal(csvCells(csv[2]!)[3], "-100.00");

  const files = unzipSync(buildExpensesXlsx([
    expense({ subcategory: "", comment: "=HYPERLINK(\"https://evil.test\")" }),
  ]));
  const sheet = new TextDecoder().decode(files["xl/worksheets/sheet1.xml"]);
  assert.match(sheet, /<t xml:space="preserve">'=HYPERLINK\(&quot;https:\/\/evil\.test&quot;\)<\/t>/);
  assert.doesNotMatch(sheet, /<f>/);
});

test("XLSX export stores rubles, liters and odometer as numeric cells", () => {
  const files = unzipSync(buildExpensesXlsx([expense()]));
  assert.deepEqual(Object.keys(files).sort(), [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/workbook.xml",
    "xl/worksheets/sheet1.xml",
  ].sort());
  const sheet = new TextDecoder().decode(files["xl/worksheets/sheet1.xml"]);
  assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">2026-03-08<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B2" t="inlineStr"><is><t xml:space="preserve">Топливо<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="D2"><v>3200.5<\/v><\/c>/);
  assert.match(sheet, /<c r="E2"><v>42.5<\/v><\/c>/);
  assert.match(sheet, /<c r="F2"><v>123456<\/v><\/c>/);
});

test("report spreadsheets preserve foreign payment details and reject mixed ledgers", () => {
  const usd = expense({ ledgerCurrency: "USD", amountKopecks: 125, exchange: { currency: "EUR", amountMinor: 100, rateMicros: 1250000 } });
  const csv = buildExpensesCsv([usd]);
  assert.match(csv, /USD/);
  assert.match(csv, /EUR,1\.00,1\.250000/);
  const xml = new TextDecoder().decode(unzipSync(buildExpensesXlsx([usd]))["xl/worksheets/sheet1.xml"]);
  assert.match(xml, /A1:J2/);
  assert.match(xml, /1\.250000/);
  assert.throws(() => buildExpensesCsv([usd, expense()]));
});

test("async XLSX export matches sync worksheet output", async () => {
  const asyncFiles = unzipSync(await buildExpensesXlsxAsync([expense()]));
  const syncFiles = unzipSync(buildExpensesXlsx([expense()]));
  assert.deepEqual(Object.keys(asyncFiles).sort(), Object.keys(syncFiles).sort());
  assert.equal(
    new TextDecoder().decode(asyncFiles["xl/worksheets/sheet1.xml"]),
    new TextDecoder().decode(syncFiles["xl/worksheets/sheet1.xml"]),
  );
});
