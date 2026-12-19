import { cleanMerchant } from "./bank-notice.ts";
import type { BankRow, BankStatement } from "./bank-types.ts";
import { isValidIsoDate } from "./date.ts";
import { parseRublesToKopecks } from "./money.ts";

const unsupported = "Нужна текстовая PDF-выписка Сбера по счёту дебетовой карты в рублях.";
const incomplete = "Не удалось сверить операции с итогами Сбера. Скачайте полную выписку за период.";
const encrypted = "PDF защищён паролем. Выберите выписку без пароля.";
const money = String.raw`(?:[+-] ?)?(?:\d{1,3}(?: \d{3})+|\d+),\d{2}`;
const movement = new RegExp(String.raw`^(\d\d)\.(\d\d)\.(\d{4}) (\d\d:\d\d) (?:\d{6} )?(.+?) (${money}) (${money})$`);
const posting = /^\d\d\.\d\d\.\d{4} (?:\d{6} )?/;
const nonPurchase = /(?:^| )(?:перевод|перечисление|снятие|выдача наличных|внесение наличных|комиссия|проценты|к[эе]шб[эе]к|зарплата|пополнение|отмена|сторно|отказ|резерв|блокировка)/iu;

function kopecks(value: string): number {
  const digits = value.replace(/^[+-] ?/, "");
  if (digits === "0,00") return 0;
  const n = parseRublesToKopecks(digits);
  if (n === null) throw new Error(incomplete);
  return value.startsWith("-") ? -n : n;
}

function totals(header: string[]): { opening: number; closing: number; credits: number; debits: number } {
  const text = header.join(" ");
  if (!/сбер/i.test(text) || !/выписка по сч[её]ту дебетовой карты/i.test(text) ||
    !/российский рубль/i.test(text)) throw new Error(unsupported);

  // Older statements put the four figures on one line. Newer layouts reorder
  // the closing balance and withdrawals, so read those figures by label.
  const columns = header.findIndex((line) => /остаток .*всего пополнений .*всего списаний .*остаток/i.test(line));
  if (columns >= 0) {
    const figures = header[columns + 1]?.match(new RegExp(`^(${money}) (${money}) (${money}) (${money})$`));
    if (!figures) throw new Error(incomplete);
    return {
      opening: kopecks(figures[1]!), credits: kopecks(figures[2]!),
      debits: kopecks(figures[3]!), closing: kopecks(figures[4]!),
    };
  }
  function amounts(label: string, count: number) {
    const entry = new RegExp(`${label}.*? (${money})$`, "i");
    const values = header.flatMap((line) => {
      const match = entry.exec(line);
      return match ? [kopecks(match[1]!)] : [];
    });
    if (values.length !== count) throw new Error(incomplete);
    return values;
  }
  const balances = amounts("остаток", 2);
  return {
    opening: balances[0]!, closing: balances[1]!,
    credits: amounts("пополнение", 1)[0]!, debits: amounts("списание", 1)[0]!,
  };
}

function merchantDescription(lines: string[], offset: number): string {
  const line = lines[offset];
  if (!line || !posting.test(line) || movement.test(line)) throw new Error(incomplete);
  const first = line.replace(posting, "");
  let text = first;
  for (const next of lines.slice(offset + 1, offset + 6)) {
    if (posting.test(next) || /^(?:продолжение|выписка|дата формирования|документ подписан|страница)/i.test(next)) break;
    if (/операция по /i.test(text)) break;
    text += " " + next;
  }
  // Only join wrapped text up to the bank's card marker. Otherwise unrelated
  // details (e.g. a signature block below the last operation) could leak in.
  return /операция по /i.test(text) ? text.replace(/операция по .*/i, "").trim() : first;
}

export function parseSberLines(lines: string[]): BankStatement {
  const start = lines.findIndex((line) => /расшифровка операций/i.test(line));
  if (start < 0) throw new Error(unsupported);
  const { opening, credits, debits, closing } = totals(lines.slice(0, start));
  const rows: BankRow[] = [];
  let totalRows = 0;
  let received = 0;
  let spent = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/^\d\d\.\d\d\.\d{4} \d\d:/.test(line)) continue;
    const match = movement.exec(line);
    if (!match) throw new Error(incomplete);
    const date = `${match[3]}-${match[2]}-${match[1]}`;
    const time = match[4]!;
    if (!isValidIsoDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(incomplete);
    const categoryHint = cleanMerchant(match[5]!);
    const amountKopecks = Math.abs(kopecks(match[6]!));
    const credit = match[6]!.startsWith("+");
    if (credit) received += amountKopecks;
    else spent += amountKopecks;
    totalRows++;
    i++;
    const description = merchantDescription(lines, i);
    const label = categoryHint + " " + description;
    const refund = /(?:^| )(?:возврат|возмещение|refund)/i.test(label);
    if (nonPurchase.test(label) || !amountKopecks || credit !== refund) continue;

    const merchant = cleanMerchant(description.replace(/^(?:возврат(?: покупки)?|оплата(?: картой)?|покупка)[: ]+/i, ""));
    if (!merchant || merchant.length > 120) throw new Error(incomplete);
    const mcc = /mcc[: ]+(\d{4})/i.exec(description)?.[1];
    rows.push({
      date, time, merchant, categoryHint, amountKopecks, direction: credit ? "refund" : "debit",
      ...(mcc ? { mcc } : {}),
    });
  }
  if (!totalRows || spent !== debits || received !== credits || opening + received - spent !== closing) {
    throw new Error(incomplete);
  }
  return { bank: "sber", rows, totalRows, skipped: totalRows - rows.length, warnings: [] };
}

interface PdfMoney {
  amount: number;
  rub: boolean;
}

function pdfMoney(raw: string): PdfMoney | null {
  const text = raw.replace(/\p{Cf}/gu, "").replace(/[−–—]/g, "-")
    .replace(/[\u00A0\u202F]/g, " ").trim();
  const match = /^([+-])?\s*(.+?)\s*(₽|руб\.?|RUB|RUR|[$€£¥])$/i.exec(text);
  if (!match) return null;
  const rub = /^(?:₽|руб\.?|rub|rur)$/i.test(match[3]!);
  const digits = match[2]!;
  const zero = /^0+(?:[.,]0+)?$/.test(digits.replace(/\s+/g, ""));
  const kopecks = zero ? 0 : parseRublesToKopecks(digits);
  if (kopecks === null) return null;
  return { amount: match[1] === "-" ? -kopecks : kopecks, rub };
}

const pdfMoneyPattern = String.raw`[+–−-]?\s*(?:\d{1,3}(?:[ \u00A0\u202F]\d{3})+|\d+)[.,]\d{2}\s*(?:₽|руб\.?|RUB|RUR|[$€£¥])`;
const pdfNonPurchase = /(?:^|[^а-яёa-z])(?:перевод[а-я]*|перечисление|между своими|снятие|выдача наличных|внесение наличных|комисси[яи]|проценты|к[эе]шб[эе]к|зарплата|пополнени[ея]|зачислени[ея]|поступлени[ея]|капитализаци[яи]|перенос остатка|отмен[а-яё]*|отклон[а-яё]*|сторно|отказ|резерв|блокировка|возврат на|p2p|c2c|transfer|cashback)(?![а-яёa-z])/i;
const pdfRefund = /(?:^|\s)(?:возврат|refund|возмещение)/i;
const pdfMcc = /(?:MCC|МСС)\s*[:=-]?\s*(\d{4})(?!\d)/i;

function pdfMerchant(text: string, bank: "ozon" | "yandex_pay"): string {
  let value = text;
  if (bank === "ozon") value = value.replace(/^оплата товаров\/услуг на платформе\s+/i, "");
  else value = value.replace(/^оплата\s+сбп\s+qr\s*\(([^)]+)\)/i, "$1");
  value = value
    .replace(/^(?:возврат(?: покупки)?|оплата(?: картой)?|покупка)(?:\s+товаров\s+и\s+услуг|\s+товаров\/услуг|\s+товаров|\s+услуг)?[.:\s]+/i, "");
  if (bank === "ozon") value = value.replace(/\s*,?\s*заказ\s*№.*$/i, "");
  return cleanMerchant(value).slice(0, 120).trim();
}

function pdfRow(result: {
  bank: "ozon" | "yandex_pay"; date: string; time?: string; description: string; amount: number;
  totalsError: string;
}): BankRow | "skip" {
  if (result.amount === 0) return "skip";
  const isRefund = pdfRefund.test(result.description);
  if (!isRefund && pdfNonPurchase.test(result.description)) return "skip";
  if ((result.amount > 0) !== isRefund) return "skip";
  const merchant = pdfMerchant(result.description, result.bank);
  if (!merchant || merchant.length > 120 || !/\p{L}/u.test(merchant)) throw new Error(result.totalsError);
  const mcc = pdfMcc.exec(result.description)?.[1];
  return {
    date: result.date, time: result.time, amountKopecks: Math.abs(result.amount),
    merchant, direction: isRefund ? "refund" : "debit",
    ...(mcc ? { mcc } : {}),
  };
}

function lineText(line: string): string {
  return line.replace(/\s+/gu, " ").trim();
}

const ozonIncomplete = "Не удалось сверить операции с итогами Озон Банка. Скачайте полную выписку за период.";
const ozonCurrency = "Нужна PDF-выписка Озон Банка в рублях.";

function ozonTotals(lines: string[]) {
  let opening: number | undefined;
  let credited: number | undefined;
  let debited: number | undefined;
  let closing: number | undefined;
  for (const raw of lines) {
    const line = lineText(raw);
    const match = /^(Входящий остаток|Итого зачислений за период|Итого списаний за период|Исходящий остаток):\s*(.+)$/i.exec(line);
    if (!match) continue;
    const money = pdfMoney(match[2]!);
    if (!money) throw new Error(ozonIncomplete);
    if (!money.rub) throw new Error(ozonCurrency);
    const amount = Math.abs(money.amount);
    switch (match[1]!.toLowerCase()) {
      case "входящий остаток": opening = amount; break;
      case "итого зачислений за период": credited = amount; break;
      case "итого списаний за период": debited = amount; break;
      case "исходящий остаток": closing = amount; break;
    }
  }
  if (opening === undefined || credited === undefined || debited === undefined || closing === undefined) {
    throw new Error(ozonIncomplete);
  }
  return { opening, credited, debited, closing };
}

export function parseOzonLines(lines: string[]): BankStatement {
  const totals = ozonTotals(lines);
  const pattern = new RegExp(String.raw`^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+(\S+)(?:\s+(.*?))?\s+(${pdfMoneyPattern})\s+(${pdfMoneyPattern})$`);
  const operations: {
    date: string; time: string; description: string; amount: number; reference?: string;
  }[] = [];
  for (const raw of lines) {
    const line = lineText(raw);
    if (!line) continue;
    if (/^(?:Итого зачислений|Итого списаний|Исходящий остаток)/i.test(line)) break;
    if (!/^\d{2}\.\d{2}\.\d{4}(?:\s|$)/.test(line)) {
      if (/^(?:Справка о движении средств|Период выписки|Входящий остаток|Дата операции|Российские рубли|Страница|Документ\b)/i.test(line)) continue;
      if (operations.length) operations.at(-1)!.description += " " + line;
      continue;
    }
    const match = pattern.exec(line);
    if (!match) throw new Error(ozonIncomplete);
    const date = `${match[3]}-${match[2]}-${match[1]}`;
    const time = `${match[4]}:${match[5]}:${match[6]}`;
    if (!isValidIsoDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) throw new Error(ozonIncomplete);
    const account = pdfMoney(match[9]!);
    const operation = pdfMoney(match[10]!);
    if (!account || !operation) throw new Error(ozonIncomplete);
    if (!account.rub) throw new Error(ozonCurrency);
    const document = match[7]!;
    operations.push({
      date, time, description: match[8] ?? "", amount: account.amount,
      ...(/^[\w.-]{1,80}$/.test(document) ? { reference: document } : {}),
    });
  }
  if (!operations.length) throw new Error(ozonIncomplete);
  let credits = 0;
  let debits = 0;
  const rows: BankRow[] = [];
  for (const operation of operations) {
    if (operation.amount > 0) credits += operation.amount;
    else debits -= operation.amount;
    const row = pdfRow({
      bank: "ozon", date: operation.date, time: operation.time, description: operation.description,
      amount: operation.amount, totalsError: ozonIncomplete,
    });
    if (row !== "skip") rows.push({ ...row, ...(operation.reference ? { reference: operation.reference } : {}) });
  }
  if (credits !== totals.credited || debits !== totals.debited || totals.opening + credits - debits !== totals.closing) {
    throw new Error(ozonIncomplete);
  }
  return { bank: "ozon", rows, totalRows: operations.length, skipped: operations.length - rows.length, warnings: [] };
}

const yandexIncomplete = "Не удалось сверить операции с итогами Яндекс Пэй. Скачайте полную выписку за период.";
const yandexCurrency = "Нужна PDF-выписка Яндекс Пэй в рублях.";
const yandexDate = String.raw`\d{2}\.\d{2}\.\d{4}`;
const yandexAmount = String.raw`[+–−-]?\d[\d \u00A0\u202F]*,\d{2}\s*₽`;

function yandexKind(lines: string[]): "card" | "deposit" | null {
  const text = lines.slice(0, 120).join("\n");
  if (/Описание операции\s+Дата и время/i.test(text) ||
    (/Дата и время/i.test(text) && /Карта/i.test(text) && /Сумма в валюте/i.test(text))) return "card";
  if (/Описание операции\s+Дата операции/i.test(text) ||
    (/Дата операции/i.test(text) && /Сумма в валюте/i.test(text))) return "deposit";
  return null;
}

function yandexTotals(lines: string[]) {
  let opening: number | undefined;
  let credited: number | undefined;
  let debited: number | undefined;
  let closing: number | undefined;
  for (const raw of lines) {
    const line = lineText(raw);
    const patterns: [RegExp, (value: number) => void][] = [
      [new RegExp(String.raw`^Входящий остаток на ${yandexDate}\s+(.+)$`, "i"), (value) => { opening = value; }],
      [new RegExp(String.raw`^Исходящий остаток за ${yandexDate}\s+(.+)$`, "i"), (value) => { closing = value; }],
      [/^(?:Итого списаний|Всего расходных операций)\s+(.+)$/i, (value) => { debited = value; }],
      [/^(?:Итого зачислений|Всего приходных операций)\s+(.+)$/i, (value) => { credited = value; }],
    ];
    for (const [pattern, assign] of patterns) {
      const match = pattern.exec(line);
      if (!match) continue;
      const money = pdfMoney(match[1]!);
      if (!money) throw new Error(yandexIncomplete);
      if (!money.rub) throw new Error(yandexCurrency);
      assign(Math.abs(money.amount));
      break;
    }
  }
  if (opening === undefined || credited === undefined || debited === undefined || closing === undefined) {
    throw new Error(yandexIncomplete);
  }
  return { opening, credited, debited, closing };
}

export function parseYandexLines(lines: string[]): BankStatement {
  const kind = yandexKind(lines);
  if (!kind) throw new Error("Нужна текстовая PDF-выписка Яндекс Пэй по договору в рублях.");
  const totals = yandexTotals(lines);
  const cardPattern = new RegExp(String.raw`^(.*?) ?(${yandexDate}) (${yandexDate})(?: (\*\d+))? (${yandexAmount}) (${yandexAmount})$`);
  const depositPattern = new RegExp(String.raw`^(.*?) (${yandexDate}) (${yandexAmount})$`);
  const skipPrefix = /^(?:Описание операции |Входящий остаток на|АО\s*[«"]?Яндекс\s*Банк|Страница |Выписка по договору|«Банковский счёт»|«Договор банковского вклада|"Сейв"»)/i;
  const skipExact = new Set(["МСК Договора", "операции обработки операции Договора", "МСК МСК"]);
  const foreignMoney = /[+–−-]?\s*\d[\d \u00A0\u202F]*[.,]\d{2}\s*(?:[$€£¥]|(?:USD|EUR|CNY|GBP|KZT|BYN)(?![\p{L}]))/iu;
  const operations: { date: string; time?: string; description: string; amount: number }[] = [];
  const pendingTime = new Map<number, string>();
  for (const raw of lines) {
    let line = lineText(raw);
    if (!line || skipPrefix.test(line) || skipExact.has(line)) continue;
    if (/^Исходящий остаток за/i.test(line)) break;
    if (kind === "card") {
      const match = cardPattern.exec(line);
      if (match) {
        const date = match[2]!.split(".").reverse().join("-");
        if (!isValidIsoDate(date)) throw new Error(yandexIncomplete);
        const operation = pdfMoney(match[5]!);
        const contract = pdfMoney(match[6]!);
        if (!operation || !contract) throw new Error(yandexIncomplete);
        if (!contract.rub) throw new Error(yandexCurrency);
        operations.push({ date, description: match[1]!.trim(), amount: contract.amount });
        continue;
      }
      if (!operations.length) {
        if (foreignMoney.test(line) && new RegExp(yandexDate).test(line)) throw new Error(yandexCurrency);
        continue;
      }
      if (foreignMoney.test(line) && new RegExp(yandexDate).test(line)) throw new Error(yandexCurrency);
      const timeMatch = /(?:^| )в (\d{2}:\d{2})$/.exec(line);
      if (timeMatch) {
        const index = operations.length - 1;
        if (!pendingTime.has(index)) pendingTime.set(index, timeMatch[1]!);
        line = line.slice(0, timeMatch.index).trim();
      }
      if (line) operations.at(-1)!.description += " " + line;
    } else {
      const match = depositPattern.exec(line);
      if (match) {
        const date = match[2]!.split(".").reverse().join("-");
        if (!isValidIsoDate(date)) throw new Error(yandexIncomplete);
        const amount = pdfMoney(match[3]!);
        if (!amount) throw new Error(yandexIncomplete);
        if (!amount.rub) throw new Error(yandexCurrency);
        operations.push({ date, description: match[1]!.trim(), amount: amount.amount });
        continue;
      }
      if (foreignMoney.test(line) && new RegExp(yandexDate).test(line)) throw new Error(yandexCurrency);
      if (operations.length) operations.at(-1)!.description += " " + line;
    }
  }
  for (const [index, time] of pendingTime) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(yandexIncomplete);
    operations[index]!.time = time;
  }
  if (!operations.length) throw new Error(yandexIncomplete);
  let credits = 0;
  let debits = 0;
  const rows: BankRow[] = [];
  for (const operation of operations) {
    if (operation.amount > 0) credits += operation.amount;
    else debits -= operation.amount;
    const row = pdfRow({
      bank: "yandex_pay", date: operation.date, time: operation.time, description: operation.description,
      amount: operation.amount, totalsError: yandexIncomplete,
    });
    if (row !== "skip") rows.push(row);
  }
  if (credits !== totals.credited || debits !== totals.debited || totals.opening + credits - debits !== totals.closing) {
    throw new Error(yandexIncomplete);
  }
  return {
    bank: "yandex_pay", rows, totalRows: operations.length, skipped: operations.length - rows.length, warnings: [],
  };
}

// Bank detection uses only the document header, before the operation table or
// section. Merchant descriptions inside operations must not pick the parser.
function documentHead(lines: string[]): string {
  const head: string[] = [];
  for (const line of lines.slice(0, 120)) {
    if (/^\d{2}\.\d{2}\.\d{4}(?:\s|$)/.test(line)) break;
    head.push(line);
    if (/^(?:Описание операции|Дата операции|ДАТА ОПЕРАЦИИ|Назначение платежа|Расшифровка операций)(?:\s|$)/i.test(line)) break;
  }
  return head.join("\n");
}

export function parseBankPdfLines(lines: string[]): BankStatement {
  const head = documentHead(lines);
  if (/расшифровка операций|выписка по сч[её]ту дебетовой карты/i.test(head)) return parseSberLines(lines);
  if (/справка о движении средств/i.test(head)) return parseOzonLines(lines);
  if (/(?:АО\s*[«"]?Яндекс\s*Банк|Яндекс\s*Пэй|Yandex\s*(?:Bank|Pay))/iu.test(head) ||
    /Описание операции\s+Дата и время/i.test(head) ||
    /Описание операции\s+Дата операции\s+Сумма в валюте/i.test(head)) {
    return parseYandexLines(lines);
  }
  throw new Error("Нужна текстовая PDF-выписка Сбера, Озон Банка или Яндекс Пэй в рублях. Для ВТБ и Райффайзена подойдёт таблица CSV/XLSX.");
}

// PDF text objects may be written column by column. Order by baseline, then x.
function pageLines(items: { x: number; y: number; text: string }[]): string[] {
  items.sort((a, b) => b.y - a.y);
  const lines: string[] = [];
  let i = 0;
  while (i < items.length) {
    const first = i++;
    while (i < items.length && items[first]!.y - items[i]!.y < 2) i++;
    const line = items.slice(first, i).sort((a, b) => a.x - b.x).map((item) => item.text).join(" ")
      .replace(/\p{Cf}/gu, "").replace(/[−–]/g, "-").replace(/\s+/gu, " ").trim();
    if (line.length > 2048) throw new Error(incomplete);
    if (line) lines.push(line);
  }
  if (!lines.length) throw new Error(unsupported);
  return lines;
}

async function readPdfLines(data: Uint8Array, mode: "statement" | "first-page"): Promise<string[]> {
  if (data.byteLength > 10 * 1024 * 1024) throw new Error("Выберите PDF до 10 МБ.");
  const decoder = new TextDecoder();
  if (decoder.decode(data.subarray(0, 5)) !== "%PDF-") throw new Error(unsupported);
  // PDF.js can recover a truncated file even with stopAtErrors enabled.
  if (mode === "statement" && !/startxref\s+\d+\s+%%EOF\s*$/.test(decoder.decode(data.subarray(-1024)))) {
    throw new Error(incomplete);
  }
  const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (typeof window !== "undefined") {
    GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  }
  const task = getDocument({
    data: new Uint8Array(data), disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, useWasm: false,
    stopAtErrors: true, verbosity: 0,
  });
  const lines: string[] = [];
  const tooLarge = new Error("Слишком большая выписка. Выберите PDF до 200 страниц за более короткий период.");
  const protectedPdf = new Error(encrypted);
  try {
    const pdf = await task.promise;
    const pageCount = mode === "first-page" ? 1 : pdf.numPages;
    if (pageCount > 200) throw tooLarge;
    if (mode === "statement" && await pdf.getPermissions()) throw protectedPdf;
    let remaining = 4 * 1024 * 1024;
    for (let i = 1; i <= pageCount; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      if (items.length > 20_000) throw tooLarge;
      const runs = [];
      for (const item of items) {
        if (!("str" in item)) continue;
        remaining -= item.str.length;
        if (remaining < 0) throw tooLarge;
        if (item.str.trim()) runs.push({ x: item.transform[4], y: item.transform[5], text: item.str });
      }
      lines.push(...pageLines(runs));
      page.cleanup();
    }
  } catch (error) {
    if (error === tooLarge) throw error;
    if (error === protectedPdf || (error instanceof Error && error.name === "PasswordException")) throw protectedPdf;
    throw new Error(unsupported);
  } finally {
    await task.destroy();
  }
  return lines;
}

export async function parseBankPdf(data: Uint8Array): Promise<BankStatement> {
  return parseBankPdfLines(await readPdfLines(data, "statement"));
}

const statementHeading = /выписка|история операций|справка (?:о|по) (?:движении|операци)|движение (?:денежных )?средств|входящий остаток|исходящий остаток|отч[её]т по (?:карт|сч[её]ту)|реестр операций|(?:account|bank) statement/i;
const statementColumns = /(?:^|[^\p{L}])дата операции(?:$|[^\p{L}])/u;
const receiptMarker = /квитанц|чек\s+по\s+операции|подтверждение\s+(?:операции|перевода|платежа)|документ\s+об\s+операции/i;
const statementColumnNames = ["дата операции", "дата платежа", "сумма", "описание", "категория", "статус", "приход", "расход", "валюта"];

export function isBankStatementLines(lines: string[]): boolean {
  if (statementHeading.test(lines.join(" "))) return true;
  if (receiptMarker.test(lines.join(" "))) return false;
  for (let i = 0; i < lines.length; i++) {
    const columns = new Set<string>();
    let hasDateHeader = false;
    for (let j = i; j < lines.length && j < i + 6; j++) {
      const normalized = lines[j]!.replace(/\s+/gu, " ").trim().toLowerCase();
      if (!normalized) continue;
      if (/\d/.test(normalized)) break;
      const hasColumn = statementColumnNames.some((column) => normalized.includes(column));
      if (!statementColumns.test(normalized) && !hasColumn) break;
      if (statementColumns.test(normalized)) hasDateHeader = true;
      for (const column of statementColumnNames) {
        if (normalized.includes(column)) columns.add(column);
      }
    }
    if (hasDateHeader && columns.size >= 2) return true;
  }
  return false;
}

export async function inspectReceiptPdf(data: Uint8Array): Promise<"statement" | "other" | "unreadable"> {
  try {
    const lines = await readPdfLines(data, "first-page");
    return isBankStatementLines(lines) ? "statement" : "other";
  } catch {
    return "unreadable";
  }
}
