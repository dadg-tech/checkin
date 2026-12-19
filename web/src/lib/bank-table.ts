import type { BankRow, BankStatement } from "./bank-types.ts";
import { cleanMerchant } from "./bank-notice.ts";
import { isValidIsoDate } from "./date.ts";
import { parseRublesToKopecks } from "./money.ts";

type AmountColumns =
  | { kind: "split"; debit: number; credit: number }
  | { kind: "movement"; amount: number; movement: number }
  | { kind: "signed"; amount: number };

function normalized(text: string): string {
  return text.trim().toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ");
}

function columns(header: string[]) {
  const fields = header.map(normalized);
  function first(...names: string[]) {
    for (const name of names) {
      const i = fields.indexOf(name);
      if (i >= 0) return i;
    }
    return -1;
  }
  let date = first("дата операции", "дата и время операции", "дата совершения операции", "дата транзакции");
  if (date < 0) date = fields.findIndex((field) => /^дата(?:\s+и\s+время)?\s+операции(?:\s*\([^)]*\))?$/.test(field));
  let description = first("описание операции", "описание", "название операции", "получатель",
    "назначение платежа", "назначение", "основание операции", "детали операции");
  if (description < 0) description = fields.findIndex((field) => field.startsWith("описание "));
  if (date < 0 || description < 0) return null;

  const debit = first("расход", "списание", "дебет", "по дебету");
  const credit = first("приход", "зачисление", "пополнение", "кредит", "по кредиту");
  const movement = first("тип движения", "направление операции", "направление", "тип операции", "тип", "движение");
  let accountAmount = first("сумма в валюте счета", "сумма платежа", "сумма операции в валюте счета");
  if (accountAmount < 0) {
    accountAmount = fields.findIndex((field) => /^сумма(?:\s|$|\()/.test(field) &&
      /(?:в\s+валют[еу]\s+сч|пересчит)/.test(field) && !/(?:остат|баланс|сальдо|лимит)/.test(field));
  }
  let amount = accountAmount >= 0 ? accountAmount : first("сумма операции", "сумма");
  if (amount < 0) {
    amount = fields.findIndex((field) => /^сумма(?:\s|$|\()/.test(field) &&
      !/(?:остат|баланс|сальдо|лимит|комисс|к[эе]шб[эе]к|бонус|cashback)/.test(field));
  }
  const status = first("статус", "статус операции");
  const mcc = first("mcc", "mcc-код", "код mcc", "мсс");
  const category = first("категория по-умолчанию", "категория по умолчанию", "категория", "категория операции");

  let money: AmountColumns;
  if (debit >= 0 && credit >= 0) money = { kind: "split", debit, credit };
  else if (amount >= 0 && movement >= 0) money = { kind: "movement", amount, movement };
  else if (amount >= 0 && (status >= 0 || mcc >= 0 || category >= 0)) money = { kind: "signed", amount };
  else return null;

  // The currency must come from the same column family as the amount.
  // Account-currency amounts pair with the account currency; debit/credit and
  // operation amounts pair with the operation currency or a generic currency.
  const accountCurrency = money.kind !== "split" && accountAmount >= 0;
  let currency: number;
  if (accountCurrency) {
    currency = first("валюта счета", "валюта платежа", "валюта");
    if (currency < 0) currency = fields.findIndex((field) => /^валюта\s+(?:счета|платежа)$/.test(field));
  } else {
    currency = first("валюта операции", "валюта");
    if (currency < 0) currency = fields.findIndex((field) => field.startsWith("валюта операции "));
  }
  if (currency < 0) return null;
  return {
    date, description, money, currency, status, mcc, category,
    time: first("время операции", "время"),
    ownCategory: first("ваша категория"),
    reference: first("референс проводки", "идентификатор операции", "id операции", "номер документа", "номер операции"),
  };
}

type Columns = NonNullable<ReturnType<typeof columns>>;

function timestamp(raw: string, time: string, excel: boolean) {
  // Excel stores dates and times as days since 1899-12-30. Monetary cells stay strings.
  if (excel && /^\d{5}(?:\.\d+)?$/.test(raw)) {
    const instant = new Date(Date.UTC(1899, 11, 30) + Math.round(Number(raw) * 86400) * 1000);
    const iso = instant.toISOString();
    raw = iso.slice(0, 10) + (/\.\d*[1-9]/.test(raw) ? " " + iso.slice(11, 19) : "");
  }
  if (excel && /^0(?:\.\d+)?$/.test(time)) {
    time = new Date(Math.round(Number(time) * 86400) * 1000).toISOString().slice(11, 19);
  }
  const ru = /^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})(?=\s|$)/.exec(raw);
  if (ru) {
    const [, d = "", m = "", y = ""] = ru;
    raw = y.padStart(4, "20") + "-" + m.padStart(2, "0") + "-" + d.padStart(2, "0") + raw.slice(ru[0].length);
  }
  const [date = "", localTime = time, extra] = raw.split(/[T\s]+/);
  if (extra !== undefined || !isValidIsoDate(date)) return null;
  if (!localTime) return { date };
  const valid = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(localTime);
  if (!valid) return null;
  return { date, time: localTime.replace(/^(\d):/, "0$1:") };
}

function rubles(value: string): number | null {
  const cleaned = value.replace(/−/g, "-").replace(/\s*(?:₽|rub|rur|руб\.?)$/i, "").trim();
  if (!/^[+-]?(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d{1,2})?$/.test(cleaned)) return null;
  if (/^[+-]?0+(?:[.,]0+)?$/.test(cleaned)) return 0;
  const amount = parseRublesToKopecks(cleaned.replace(/^[+-]/, ""));
  return amount === null ? null : cleaned.startsWith("-") ? -amount : amount;
}

function movementAmount(cells: string[], money: AmountColumns): number | null {
  if (money.kind === "split") {
    const debit = rubles(cells[money.debit] || "0");
    const credit = rubles(cells[money.credit] || "0");
    if (debit === null || credit === null || credit < 0 || (debit && credit)) return null;
    return credit || -Math.abs(debit);
  }
  const amount = rubles(cells[money.amount] ?? "");
  if (money.kind === "signed" || amount === null) return amount;
  switch (normalized(cells[money.movement] ?? "")) {
    case "списание":
    case "расход":
    case "покупка":
    case "оплата":
      return -Math.abs(amount);
    case "пополнение":
    case "зачисление":
    case "приход":
    case "возврат":
      return amount < 0 ? null : amount;
    default:
      return null;
  }
}

const nonPurchase = /(?:^|[^а-яёa-z])(?:перевод[а-я]*|перечисление|между своими|снятие|выдача наличных|внесение наличных|комисси[яи]|проценты|к[эе]шб[эе]к|зарплата|пополнени[ея]|зачислени[ея]|поступлени[ея]|капитализаци[яи]|перенос остатка|отмен[а-яё]*|отклон[а-яё]*|сторно|отказ|резерв|блокировка|код подтверждения|пароль|никому|p2p|c2c|transfer|cashback)(?![а-яёa-z])/i;
const cashOrTransfer = /^(?:4829|601[01]|653\d|6540)$/;
const refund = /(?:^|\s)(?:возврат|refund|возмещение)/i;
const mccPattern = /(?:MCC|МСС)\s*[:=-]?\s*(\d{4})(?!\d)/i;
const successful = /^(?:ок|ok|успешн(?:о|а|ый)|(?:успешно )?(?:проведен|выполнен|завершен|подтвержден|обработан|исполнен)[оа]?)$/;
const unsettled = /^(?:failed|declined|pending|cancelled|отклон|отмен|отказ|ошиб|не |в обработке|ожид|заблок|резерв)/;

function cleanLabel(text: string): string {
  return cleanMerchant(text.slice(0, 512).replace(/(?:номер карты|сч[её]т получателя).*$/i, "")).slice(0, 120).trim();
}

function merchantName(text: string, bank: TableBank): string {
  // Alfa card descriptions can start with a masked card and country/city path.
  const name = text.split(/\\[A-Z]{2,3}\\[^\\]*\\/i).at(-1) ?? "";
  let cleaned = name.replace(mccPattern, "")
    .replace(/\s+\d{2}\.\d{2}\.\d{2,4}\b.*$/, "")
    .replace(/\s+\d+[,.]\d{2}\s*(?:RUR|RUB|₽).*$/i, "");
  if (bank === "tbank" || bank === "alfa") {
    // Preserve legacy merchant normalization so previously imported T-Bank/Alfa rows keep identical fingerprints.
    return cleanLabel(cleaned.replace(/^(?:возврат(?: покупки)?|оплата(?: картой)?|покупка)[:\s]+/i, ""));
  }
  return cleanLabel(cleaned
    .replace(/^оплата товаров\/услуг на платформе\s+/i, "")
    .replace(/\s*,?\s*заказ\s*№.*$/i, "")
    .replace(/^(?:возврат(?: покупки)?|оплата(?: картой)?|покупка)(?:\s+товаров\s+и\s+услуг|\s+товаров\/услуг|\s+товаров|\s+услуг)?[.:\s]+/i, ""));
}

function parseRow(cells: string[], c: Columns, excel: boolean, bank: TableBank): BankRow | "skip" | "invalid" {
  const cell = (index: number) => (cells[index] ?? "").replace(/\s+/g, " ").trim();
  const status = normalized(cell(c.status));
  if (c.status >= 0 && !successful.test(status)) return unsettled.test(status) ? "skip" : "invalid";
  const currency = cell(c.currency);
  if (!/^(?:rub|rur|₽|руб\.?|российский рубль|рубли|643|810)$/i.test(currency)) return currency ? "skip" : "invalid";
  const description = cell(c.description);
  const category = cell(c.category);
  const mcc = cell(c.mcc) || mccPattern.exec(description)?.[1];
  if (nonPurchase.test(category + " " + description) || cashOrTransfer.test(mcc ?? "")) return "skip";

  const amount = movementAmount(cells, c.money);
  if (amount === null) return "invalid";
  // T-Bank may keep the original merchant and purchase category for a card refund.
  const cardCredit = c.money.kind === "signed" && amount > 0 && category !== "" && /^[4578]\d{3}$/.test(mcc ?? "");
  const movement = c.money.kind === "movement" ? cell(c.money.movement) : "";
  const isRefund = cardCredit || refund.test(category + " " + description + " " + movement);
  if (amount === 0 || (amount > 0) !== isRefund) return "skip";
  const date = timestamp(cell(c.date), cell(c.time), excel);
  const merchant = merchantName(description, bank);
  if (!date || !/\p{L}/u.test(merchant)) return "invalid";
  const categoryHint = cleanLabel(cell(c.ownCategory) || category);
  const reference = cell(c.reference);
  return {
    ...date, amountKopecks: Math.abs(amount), merchant, direction: isRefund ? "refund" : "debit",
    ...(mcc && /^\d{4}$/.test(mcc) ? { mcc } : {}),
    ...(categoryHint ? { categoryHint } : {}),
    ...(reference && /^[\w.-]{1,80}$/.test(reference) ? { reference } : {}),
  };
}

type TableBank = "tbank" | "alfa" | "vtb" | "ozon" | "yandex_pay" | "raiffeisen";

function tableBank(context: string, header: string[], headerFields: string[], money: AmountColumns): TableBank {
  const text = context + " " + header.join(" ");
  // Explicit bank names in the document header win over column-shape heuristics.
  if (/(?:^|[^\p{L}])(?:райффайзен(?:банк)?|raiffeisen)(?:$|[^\p{L}])/iu.test(text)) return "raiffeisen";
  if (/(?:^|[^\p{L}])(?:озон|ozon)(?:$|[^\p{L}])/iu.test(text)) return "ozon";
  if (/(?:^|[^\p{L}])(?:яндекс|yandex)(?:$|[^\p{L}])/iu.test(text)) return "yandex_pay";
  if (/(?:^|[^\p{L}])(?:втб|vtb)(?:$|[^\p{L}])/iu.test(text)) return "vtb";
  if (/выписка по счету\/карте/i.test(text) ||
    headerFields.includes("номер карты/счета/договора") ||
    headerFields.some((field) => /^сумма(?:\s|$|\()/.test(field) && /пересчит/.test(field))) {
    return "vtb";
  }
  return money.kind === "signed" ? "tbank" : "alfa";
}

function referenceColumn(fields: string[], bank: TableBank): number {
  // T-Bank statements keep the original reference columns so previously
  // imported rows retain the exact same fingerprint.
  const names = bank === "tbank"
    ? ["референс проводки", "идентификатор операции", "id операции"]
    : ["референс проводки", "идентификатор операции", "id операции", "номер документа", "номер операции"];
  for (const name of names) {
    const i = fields.indexOf(name);
    if (i >= 0) return i;
  }
  return -1;
}

export function parseBankTable(table: Iterable<string[]>, excel = false): BankStatement {
  let header: Columns | null = null;
  let headerFields: string[] = [];
  let context = "";
  let bank: TableBank = "alfa";
  let totalRows = 0;
  let invalid = 0;
  const rows: BankRow[] = [];
  for (const cells of table) {
    if (!header) {
      const found = columns(cells);
      if (!found) {
        if (context.length < 4096) context += " " + cells.join(" ");
        continue;
      }
      header = found;
      headerFields = cells.map(normalized);
      bank = tableBank(context, cells, headerFields, header.money);
      header.reference = referenceColumn(headerFields, bank);
      continue;
    }
    if (++totalRows > 20_000) throw new Error("В выписке больше 20 000 строк. Выберите период покороче.");
    const result = parseRow(cells, header, excel, bank);
    if (result === "invalid") invalid++;
    else if (result !== "skip") rows.push(result);
  }
  if (!header) throw new Error("Не удалось определить столбцы. Выберите историю операций Т-Банка, Альфа-Банка, ВТБ или Райффайзена.");
  if (!totalRows) throw new Error("В файле нет операций за выбранный период.");
  if (invalid === totalRows) throw new Error("Проверьте формат дат, сумм и статусов операций в выписке.");
  return {
    bank,
    rows, totalRows, skipped: totalRows - rows.length,
    warnings: invalid ? [`Не удалось разобрать строк: ${invalid}. Проверьте даты, суммы и статусы в исходном файле.`] : [],
  };
}
