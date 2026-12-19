import { t } from "./i18n.ts";
import type { BankStatement } from "./bank-types.ts";
import { parseBankTable } from "./bank-table.ts";

function decode(data: Uint8Array): string {
  if (data.byteLength > 10 * 1024 * 1024) throw new Error(t("bank-csv.fileExceeds10MBSelectAOneMonth"));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1251").decode(data);
  }
}

// Descriptions can contain delimiters, escaped quotes and embedded newlines.
export function* csvRecords(text: string, delimiter: string): Generator<string[]> {
  let row: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else if (quoted || i === start) quoted = !quoted;
      continue;
    }
    if (quoted || (ch !== delimiter && ch !== "\n" && ch !== "\r" && i < text.length)) continue;
    const field = text.slice(start, i).trim();
    if (field.length > 8192 || row.length >= 128) throw new Error(t("bank-csv.aRowIsTooLongDownloadTheOriginal"));
    if (field.startsWith('"') && !field.endsWith('"')) throw new Error(t("bank-csv.damagedStatementFileDownloadItAgainFromYour"));
    row.push(field.startsWith('"') ? field.slice(1, -1).replaceAll('""', '"').trim() : field);
    if (ch !== delimiter) {
      if (row.some(Boolean)) yield row;
      row = [];
      if (ch === "\r" && text[i + 1] === "\n") i++;
    }
    start = i + 1;
  }
  if (quoted) throw new Error(t("bank-csv.theFileEndsMidRowDownloadItAgain"));
}

export function parseBankCsv(data: Uint8Array): BankStatement {
  const text = decode(data);
  const header = text.slice(0, 32_768).split(/[\r\n]+/).find((line) =>
    /дата\s+(?:и\s+время\s+)?(?:операции|совершения операции|транзакции)/i.test(line));
  if (!header) throw new Error(t("bank-csv.transactionDateColumnMissingDownloadTheOriginalTransaction"));
  const delimiter = header.includes(";") ? ";" : header.includes("\t") ? "\t" : ",";
  return parseBankTable(csvRecords(text, delimiter));
}
