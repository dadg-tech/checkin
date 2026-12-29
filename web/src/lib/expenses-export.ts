import { t } from "./i18n.ts";
import type { Expense } from "@shared/types";
import { strToU8, zip, zipSync } from "fflate";
import { getCategoryMeta } from "./categories.ts";

export type ExpenseExportFormat = "csv" | "xlsx";

function headers(expenses: readonly Expense[]) {
  const code = expenses[0]?.ledgerCurrency || "RUB";
  if (expenses.some((item) => (item.ledgerCurrency || "RUB") !== code)) {
    throw new Error(t("expenses-export.selectOneLedgerCurrencyToExport"));
  }
  const amount = code === "RUB" ? t("expenses-export.amountRUB") : `${t("expenses-export.amount")}, ${code}`;
  const base = [t("expenses-export.date"), t("expenses-export.category"), t("expenses-export.description"), amount,
    t("expenses-export.liters"), t("expenses-export.odometerKm"), t("expenses-export.refund")];
  if (expenses.some((item) => item.exchange)) {
    base.push(t("expenses-export.originalCurrency"), t("expenses-export.originalAmount"), t("expenses-export.rate"));
  }
  return base;
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const FORMULA_PREFIX = /^[=+\-@\t\r\n＝＋－＠]/;

type ExportCell =
  | { kind: "text"; text: string }
  | { kind: "number"; text: string; value: number }
  | { kind: "empty" };

function text(value: string): ExportCell {
  return value ? { kind: "text", text: value } : { kind: "empty" };
}

// Spreadsheet apps execute cell values that start with a formula marker.
export function neutralizeSpreadsheetFormula(value: string): string {
  return FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

function refundStatus(expense: Expense): string {
  if (!expense.isRefund) return "";
  const reason = expense.refundReason?.trim();
  const label = t("expenses-export.refund");
  return reason ? `${label}: ${reason}` : label;
}

function exportRows(expenses: readonly Expense[]): ExportCell[][] {
  const withExchange = expenses.some((item) => item.exchange);
  return expenses.map((expense) => {
    const date = expense.datePrecision === "month" ? expense.date.slice(0, 7) : expense.date;
    const description = [expense.subcategory?.trim(), expense.comment.trim()].filter(Boolean).join(" · ");
    const x = expense.exchange;
    const amount = expense.amountKopecks / 100;
    return [
      text(date),
      text(getCategoryMeta(expense.category).label),
      text(description),
      { kind: "number", value: amount, text: amount.toFixed(2) },
      expense.liters === null ? { kind: "empty" } : { kind: "number", value: expense.liters, text: String(expense.liters) },
      expense.odometerKm === null ? { kind: "empty" } : { kind: "number", value: expense.odometerKm, text: String(expense.odometerKm) },
      text(refundStatus(expense)),
      ...(withExchange ? [text(x?.currency ?? ""), text(x ? (x.amountMinor / 100).toFixed(2) : ""),
        text(x ? (x.rateMicros / 1_000_000).toFixed(6) : "")] : []),
    ];
  });
}

function csvField(cell: ExportCell): string {
  if (cell.kind === "empty") return "";
  if (cell.kind === "number") return cell.text;
  const safe = neutralizeSpreadsheetFormula(cell.text);
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function buildExpensesCsv(expenses: readonly Expense[]): string {
  const header = headers(expenses).map((value) => csvField({ kind: "text", text: value }));
  const lines = [header.join(","), ...exportRows(expenses).map((row) => row.map(csvField).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function columnName(index: number): string {
  let name = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  }
  return name;
}

function xmlEscape(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sheetCell(cell: ExportCell, ref: string, headerStyle: boolean): string {
  const style = headerStyle ? ' s="1"' : "";
  if (cell.kind === "number") return `<c r="${ref}"${style}><v>${cell.value}</v></c>`;
  if (cell.kind === "text") {
    const safe = neutralizeSpreadsheetFormula(cell.text);
    return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(safe)}</t></is></c>`;
  }
  return `<c r="${ref}"${style}/>`;
}

const yieldInterval = 500;

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function sheetRowXml(cells: ExportCell[], rowIndex: number): string {
  const rowRef = rowIndex + 1;
  const content = cells
    .map((cell, columnIndex) => sheetCell(cell, `${columnName(columnIndex)}${rowRef}`, rowIndex === 0))
    .join("");
  return `<row r="${rowRef}">${content}</row>`;
}

function wrapSheetXml(body: string, rowCount: number, columnCount: number): string {
  const lastColumn = columnName(columnCount - 1);
  return `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<dimension ref="A1:${lastColumn}${rowCount}"/><sheetData>${body}</sheetData></worksheet>`;
}

function sheetXml(rows: ExportCell[][]): string {
  const body = rows.map(sheetRowXml).join("");
  return wrapSheetXml(body, rows.length, rows[0]!.length);
}

async function sheetXmlAsync(rows: ExportCell[][]): Promise<string> {
  const parts: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    parts.push(sheetRowXml(rows[i]!, i));
    if ((i + 1) % yieldInterval === 0) await yieldToMain();
  }
  return wrapSheetXml(parts.join(""), rows.length, rows[0]!.length);
}

function expensesXlsxFiles(sheet: string): Record<string, Uint8Array> {
  return {
    "[Content_Types].xml": strToU8(`${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + "</Types>"),
    "_rels/.rels": strToU8(`${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + "</Relationships>"),
    "xl/workbook.xml": strToU8(`${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" `
      + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<sheets><sheet name="' + xmlEscape(t("expenses-export.expenses")) + '" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8(`${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + "</Relationships>"),
    "xl/styles.xml": strToU8(`${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border/></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
      + "</styleSheet>"),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
  };
}

export function buildExpensesXlsx(expenses: readonly Expense[]): Uint8Array {
  const header = headers(expenses).map((value) => ({ kind: "text", text: value }) as ExportCell);
  const sheet = sheetXml([header, ...exportRows(expenses)]);
  return zipSync(expensesXlsxFiles(sheet), { level: 6 });
}

export async function buildExpensesXlsxAsync(expenses: readonly Expense[]): Promise<Uint8Array> {
  const header = headers(expenses).map((value) => ({ kind: "text", text: value }) as ExportCell);
  const sheet = await sheetXmlAsync([header, ...exportRows(expenses)]);
  return new Promise((resolve, reject) => {
    zip(expensesXlsxFiles(sheet), { level: 6 }, (error, data) => {
      if (error) reject(error);
      else resolve(data);
    });
  });
}
