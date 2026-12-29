import { strToU8, zip, zipSync, type AsyncZippable } from "fflate";
import { csvRecords } from "./bank-csv.ts";
import { spreadsheetTables, spreadsheetTablesAsync } from "./bank-xlsx.ts";
import { t } from "./i18n.ts";

const spreadsheet = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const mime = `${spreadsheet}.sheet`;
const tooLarge = t("expense-xlsx.thisWorkbookIsTooLargeUseCSV");
const maxBytes = 5 * 1024 * 1024;
const yieldInterval = 500;

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function rowsToCsvFile(rows: string[][]): File {
  if (rows.length > 10001) throw new Error(tooLarge);
  const header = rows[0]!;
  const date = header.findIndex((name) => /^(date|дата)$/i.test(name));
  const lines: string[] = [];
  let length = 0;
  for (const row of rows) {
    // Excel stores calendar dates as serial days in the 1900 date system.
    if (date >= 0 && /^\d{5}$/.test(row[date] ?? "")) {
      row[date] = new Date(Date.UTC(1899, 11, 30) + Number(row[date]) * 86400000).toISOString().slice(0, 10);
    }
    row.length = Math.max(row.length, header.length);
    const line = Array.from(row, (value) => '"' + (value ?? "").replaceAll('"', '""') + '"').join(",") + "\n";
    length += line.length;
    if (length > maxBytes) throw new Error(tooLarge);
    lines.push(line);
  }
  const file = new File(lines, "expenses.csv", { type: "text/csv" });
  if (file.size > maxBytes) throw new Error(tooLarge);
  return file;
}

export function expenseCsv(data: Uint8Array): File {
  const tables = spreadsheetTables(data);
  const first = tables.next();
  if (first.done || !first.value[0] || !tables.next().done) throw new Error(t("expense-xlsx.chooseAWorkbookWithOneExpenseSheet"));
  return rowsToCsvFile(first.value);
}

export async function expenseCsvAsync(data: Uint8Array): Promise<File> {
  const tables = spreadsheetTablesAsync(data);
  const first = await tables.next();
  if (first.done || !first.value[0] || !(await tables.next()).done) throw new Error(t("expense-xlsx.chooseAWorkbookWithOneExpenseSheet"));
  return rowsToCsvFile(first.value);
}

const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

function relationship(type: string, target: string) {
  return strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`);
}

function serializeCsvRow(row: string[], index: number): string {
  let out = `<row r="${index}">`;
  row.forEach((value, col) => {
    if (!value) return;
    const address = String.fromCharCode(65 + col) + index;
    if (index > 1 && col >= 2 && col <= 4 && /^-?\d+(\.\d+)?$/.test(value)) {
      out += `<c r="${address}"><v>${value}</v></c>`;
    } else {
      if (/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value)) {
        throw new Error(t("expense-xlsx.theTextContainsCharactersExcelCannotDisplayUse"));
      }
      const text = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      out += `<c r="${address}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
    }
  });
  return out + "</row>";
}

function workbookArchiveEntries(sheetXml: Uint8Array): Record<string, Uint8Array> {
  return {
    "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${spreadsheet}.worksheet+xml"/>
    </Types>`),
    "_rels/.rels": relationship("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": strToU8(`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Expenses" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": relationship("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": sheetXml,
  };
}

function zipAsync(entries: AsyncZippable): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(entries, (error, data) => {
      if (error) reject(error);
      else resolve(data);
    });
  });
}

export function expenseWorkbook(csv: string) {
  if (strToU8(csv).length > maxBytes) throw new Error(tooLarge);
  let sheet = `<worksheet xmlns="${main}"><sheetData>`;
  let index = 0;
  for (const row of csvRecords(csv, ",")) {
    if (++index > 10001 || row.length > 26) throw new Error(tooLarge);
    sheet += serializeCsvRow(row, index);
    if (sheet.length > 15 * 1024 * 1024) throw new Error(tooLarge);
  }
  const xml = strToU8(sheet + "</sheetData></worksheet>");
  if (xml.length > 15 * 1024 * 1024) throw new Error(tooLarge);
  return zipSync(workbookArchiveEntries(xml));
}

export async function expenseWorkbookAsync(csv: string): Promise<Uint8Array> {
  if (strToU8(csv).length > maxBytes) throw new Error(tooLarge);
  let sheet = `<worksheet xmlns="${main}"><sheetData>`;
  let index = 0;
  for (const row of csvRecords(csv, ",")) {
    if (++index > 10001 || row.length > 26) throw new Error(tooLarge);
    sheet += serializeCsvRow(row, index);
    if (sheet.length > 15 * 1024 * 1024) throw new Error(tooLarge);
    if (index % yieldInterval === 0) await yieldToMain();
  }
  const xml = strToU8(sheet + "</sheetData></worksheet>");
  if (xml.length > 15 * 1024 * 1024) throw new Error(tooLarge);
  return zipAsync(workbookArchiveEntries(xml));
}

export async function downloadExpenses(url: string) {
  const response = await fetch(url, { cache: "no-store" });
  if (response.status === 403) {
    const body = await response.json().catch(() => null);
    if (body?.error?.code === "reauth_required") {
      throw new Error(t("expense-xlsx.signInAgainWithYourKeyOrTelegram"));
    }
  }
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
    throw new Error(t("expense-xlsx.couldNotDownloadExpensesTryAgain"));
  }
  const data = await expenseWorkbookAsync(await response.text());
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: mime }));
  anchor.download = "checkin-expenses.xlsx";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
}
