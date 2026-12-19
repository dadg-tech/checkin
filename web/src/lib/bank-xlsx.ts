import { t } from "./i18n.ts";
import { unzipSync } from "fflate";
import { parseBankTable } from "./bank-table.ts";
import type { BankStatement } from "./bank-types.ts";

const badFile = t("bank-xlsx.couldNotOpenExcelFileCheckTheSpreadsheet");
const oversized = t("bank-xlsx.spreadsheetTooLargeSelectAShorterPeriod");

function workbook(data: Uint8Array) {
  if (data.byteLength > 10 * 1024 * 1024) throw new Error(oversized);
  let remaining = 16 * 1024 * 1024;
  let entries = 0;
  const selected = new Set<string>();
  try {
    return unzipSync(data, {
      filter({ name, originalSize, size }) {
        if (++entries > 512) throw new Error(oversized);
        if (!/^xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name)) return false;
        if (selected.has(name)) throw new Error(badFile);
        selected.add(name);
        remaining -= Math.max(originalSize, size);
        if (!Number.isSafeInteger(remaining) || remaining < 0 || selected.size > 10) throw new Error(oversized);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === oversized) throw error;
    throw new Error(badFile);
  }
}

function xml(data: Uint8Array): Document {
  const source = new TextDecoder().decode(data);
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|\uFFFD/i.test(source)) throw new Error(badFile);
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.getElementsByTagNameNS("*", "parsererror").length) throw new Error(badFile);
  return doc;
}

function column(address: string): number {
  const letters = /^([A-Z]{1,2})\d+$/.exec(address)?.[1];
  if (!letters) throw new Error(badFile);
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function* sheetRows(sheet: Document, shared: string[]): Generator<string[]> {
  if (sheet.getElementsByTagNameNS("*", "f").length) {
    throw new Error(t("bank-xlsx.fileContainsFormulasDownloadTheOriginalTransactionHistory"));
  }
  const rows = sheet.getElementsByTagNameNS("*", "row");
  if (rows.length > 20_100) throw new Error(oversized);
  for (const row of rows) {
    const fields: string[] = [];
    for (const cell of row.children) {
      if (cell.localName !== "c") continue;
      const address = cell.getAttribute("r");
      const index = address ? column(address) : fields.length;
      if (index >= 128) throw new Error(oversized);
      if (fields[index] !== undefined) throw new Error(badFile);
      const type = cell.getAttribute("t");
      const raw = cell.getElementsByTagNameNS("*", type === "inlineStr" ? "is" : "v")[0]?.textContent?.trim() ?? "";
      let value = raw;
      if (type === "s") {
        const label = /^\d+$/.test(raw) ? shared[Number(raw)] : undefined;
        if (label === undefined) throw new Error(badFile);
        value = label;
      }
      if (value.length > 8192) throw new Error(oversized);
      fields[index] = value;
    }
    if (fields.some(Boolean)) yield fields;
  }
}

export function* spreadsheetTables(data: Uint8Array): Generator<string[][]> {
  const files = workbook(data);
  const sheets = Object.keys(files).filter((path) => path.startsWith("xl/worksheets/"));
  if (!sheets.length) throw new Error(badFile);
  if (files["xl/workbook.xml"]) {
    const props = xml(files["xl/workbook.xml"]).getElementsByTagNameNS("*", "workbookPr")[0];
    if (/^(?:true|1)$/.test(props?.getAttribute("date1904") ?? "")) {
      throw new Error(t("bank-xlsx.unsupportedSpreadsheetDateFormatUseThe1900Date"));
    }
  }
  const strings = files["xl/sharedStrings.xml"];
  const shared = strings
    ? Array.from(xml(strings).getElementsByTagNameNS("*", "si"), (item) => item.textContent?.trim() ?? "")
    : [];
  for (const path of sheets) {
    const data = files[path];
    if (!data) continue;
    yield Array.from(sheetRows(xml(data), shared));
  }
}

export async function parseBankXlsx(data: Uint8Array): Promise<BankStatement> {
  let statement: BankStatement | undefined;
  for (const table of spreadsheetTables(data)) {
    if (!table.some((row) => row.some((cell) =>
      /дата\s+(?:и\s+время\s+)?(?:операции|совершения операции|транзакции)/i.test(cell)))) continue;
    if (statement) throw new Error(t("bank-xlsx.multipleStatementsInThisWorkbookUploadHistoryFor"));
    statement = parseBankTable(table, true);
  }
  if (!statement) throw new Error(t("bank-xlsx.noTransactionHistoryFoundCheckTheSpreadsheetAnd"));
  return statement;
}
