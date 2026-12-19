import { t } from "./i18n.ts";
import { isValidIsoDate, todayIso } from "./date.ts";
import { parseRublesToKopecks } from "./money.ts";
import type { BankStatement } from "./bank-types.ts";

const balance = /(?:баланс|доступн[оы]|остаток|на сч[её]те|лимит|balance|available)/iu;

// Keep only the merchant part, never the complete notification or statement line.
export function cleanMerchant(text: string): string {
  if (text.length > 4096) return "";
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\b\d{4}(?:[ -]+\d{4}){3}\b|\b\d{4}[ -]+(?:[*•●×xх][ -]*)+\d{4}\b/giu, " ")
    .replace(/(?:(?:по|с) )?карт(?:а|ы|е|у|ой)?\s*[:№-]?\s*[*•●×xх]*\s*\d{4}(?!\d)/giu, " ")
    .replace(/(?:visa|mastercard|maestro|mir|мир|сч[её]т)[\s*•●-]*\d{4}(?!\d)|[*•●×xх]+[\s-]*\d{4}(?!\d)/giu, " ")
    .replace(/(?:mcc|ммс|мсс)\s*[:=-]?\s*\d{4}/giu, " ")
    .replace(/(?:терминал|авторизац|референс|номер сч[её]та|код подтверждения|получатель|операция по карте|карта [*•\d]|https?:|www\.|(?:^|\s)\S+@|\+7\s*\(?\d|(?:\d[\s()-]*){6}).*/iu, " ")
    .split(balance, 1)[0]!
    .replace(/\s+/gu, " ")
    .replace(/^[\s.,:;\-–—]+|[\s.,:;\-–—]+$/gu, "")
    .trim();
}

const purchase = /(?<!\p{L})(?:покупка|оплата|оплачено|списание|списано|списали|purchase|payment)(?!\p{L})/giu;
const bank = /(?<!\p{L})(?:сбер(?:банк(?: онлайн)?)?|sberbank|тинькофф|tinkoff|[тt][‑ -]?(?:банк|bank)|альфа[‑ -]?банк|alfa[ -]?bank|втб(?: онлайн)?|vtb)(?!\p{L})/giu;
const card = /(?:\b\d{4}(?:[ -]+\d{4}){3}\b|(?:(?:\b\d{4}[ -]+)?(?:[*•●×xх][ -]*)+|(?:mastercard(?: world)?|maestro|visa|мир|mir|(?:по )?карт(?:а|ы|е|у|ой)|сч[её]т|black)[ .:№*•●×xх-]*)\d{4}\b)/giu;
const unsafe = /возврат|отмен[аеыио]|попытк|ошибк|ожида|подтвержд|отклон|отказ|не (?:выполнен|прош|провед|заверш|успеш|удалос|оплачен|списан|хватает)|недостаточно|неуспеш|резерв|холд|заблокир|авторизац|в обработке|пополн|зачисл|поступлен|перев[оё]д|снятие|комисси|к[эе]шб[эе]к|cashback|refund|declined|transfer|pending|получател|никому не|пароль|(?:код|pin|otp|cvc|cvv)[ :–-]*\d|код для|одноразовый|подтвердите|кассовый чек|выписк|bank statement|\+/iu;
export function isNoticeMerchant(name: string): boolean {
  return /^[\p{L}][\p{L}\d &'.№/«»_-]{1,59}$/u.test(name) &&
    !/\d{4}|(?:\d[ -]*){5}|номер карты/iu.test(name) && !unsafe.test(name);
}

const noticeDate = /\b(?:\d{2}\.\d{2}\.(?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2})\b/g;
const noticeTime = /\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
const rubles = /(?<![\p{L}\d.,])(?<amount>\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?) *(?:₽|руб(?:лей|ля|ль)?|р|rub|rur)(?![\p{L}\d])/giu;

// Return only the local preview fields. Never return the pasted text.
export function parseBankNotice(raw: string, fallbackDate = todayIso()): BankStatement {
  const invalid = () => new Error(t("bank-notice.couldNotIdentifyOnePurchasePasteANotification"));
  const text = raw.replace(/\p{Cf}/gu, "").replace(/\s+/gu, " ").trim();
  if (!text || text.length > 1024 || unsafe.test(text)) throw invalid();
  const operations = [...text.matchAll(purchase)];
  if (operations.length > 1) throw invalid();
  const op = operations[0];
  const prefix = op ? text.slice(0, op.index).split(balance, 1)[0]! : "";
  if ([...prefix.matchAll(rubles)].length) throw invalid();
  if (!op && !/(?:^| )[−–-] *\d/u.test(text)) throw invalid();
  const details = (op ? text.slice(op.index + op[0].length) : text).split(balance, 1)[0]!;
  if (/\b(?:USD|EUR|CNY|GBP|KZT|BYN)\b|[$€£₸]/iu.test(details)) throw invalid();

  const dated = prefix + " " + details;
  const dates = [...dated.matchAll(noticeDate)];
  const clocks = [...dated.matchAll(noticeTime)];
  if (dates.length > 1 || clocks.length > 1) throw invalid();
  let date = dates[0]?.[0] ?? fallbackDate;
  if (date.includes(".")) {
    const [day, month, year] = date.split(".");
    date = `${year!.length === 2 ? "20" : ""}${year}-${month}-${day}`;
  }
  if (!isValidIsoDate(date)) throw invalid();
  const time = clocks[0]?.[0].padStart(clocks[0][0].split(":").length === 3 ? 8 : 5, "0");
  if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) throw invalid();

  const scrubbed = details.replace(card, " ").replace(bank, " ").replace(noticeDate, " ").replace(noticeTime, " ")
    .replace(/(?:mcc|мсс) *[:=-]? *\d{4}\b/giu, " ")
    .replace(/(?<!\p{L})(?:по карте|карта|картой|через сбп|по сбп|сбп|на сумму)(?!\p{L})/giu, " ");
  const amounts = [...scrubbed.matchAll(rubles)];
  if (amounts.length !== 1) throw invalid();
  const amount = amounts[0]!;
  const amountKopecks = parseRublesToKopecks(amount.groups!.amount!);
  const before = scrubbed.slice(0, amount.index).replace(/^[ ,.:;−–—-]+|[ ,.:;−–—-]+$/gu, "");
  const after = scrubbed.slice(amount.index + amount[0].length).replace(/^[ ,.:;−–—-]+|[ ,.:;−–—-]+$/gu, "");
  if (before && (after || /\d$/.test(before) || amount.groups!.amount!.includes(" "))) throw invalid();
  const merchant = (before || after).replace(/^(?:в|у|магазин|продавец) +/iu, "").replace(/ +/g, " ");
  if (amountKopecks === null || !isNoticeMerchant(merchant)) throw invalid();
  return {
    bank: "notice", totalRows: 1, skipped: 0, warnings: [],
    rows: [{ date, time, amountKopecks, merchant, direction: "debit" }],
  };
}
