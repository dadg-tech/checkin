import type { BankStatement } from "./bank-types.ts";
import { parseBankTable } from "./bank-table.ts";

function decode(data: Uint8Array): string {
  if (data.byteLength > 10 * 1024 * 1024) throw new Error("Файл больше 10 МБ. Выберите выписку за один месяц.");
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
    if (field.length > 8192 || row.length >= 128) throw new Error("В файле слишком длинная строка. Скачайте исходную выписку из приложения банка без редактирования.");
    if (field.startsWith('"') && !field.endsWith('"')) throw new Error("Файл выписки повреждён. Скачайте его из приложения банка заново.");
    row.push(field.startsWith('"') ? field.slice(1, -1).replaceAll('""', '"').trim() : field);
    if (ch !== delimiter) {
      if (row.some(Boolean)) yield row;
      row = [];
      if (ch === "\r" && text[i + 1] === "\n") i++;
    }
    start = i + 1;
  }
  if (quoted) throw new Error("Файл выписки оборвался на середине строки. Скачайте его из приложения банка заново.");
}

export function parseBankCsv(data: Uint8Array): BankStatement {
  const text = decode(data);
  const header = text.slice(0, 32_768).split(/[\r\n]+/).find((line) =>
    /дата\s+(?:и\s+время\s+)?(?:операции|совершения операции|транзакции)/i.test(line));
  if (!header) throw new Error("Не нашли столбец с датой операции. Скачайте историю операций из банка без изменений.");
  const delimiter = header.includes(";") ? ";" : header.includes("\t") ? "\t" : ",";
  return parseBankTable(csvRecords(text, delimiter));
}
