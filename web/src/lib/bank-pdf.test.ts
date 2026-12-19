import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inspectReceiptPdf, isBankStatementLines, parseBankPdf, parseBankPdfLines, parseOzonLines, parseSberLines, parseYandexLines } from "./bank-pdf.ts";

const sample = readFileSync(new URL("../../e2e/fixtures/bank-sber-debit.pdf", import.meta.url));
const header = [
  "Заказано в СберБанк Онлайн",
  "Выписка по счёту дебетовой карты",
  "Валюта РОССИЙСКИЙ РУБЛЬ",
];
const columns = [
  ...header,
  "Итого по операциям с 01.09.2025 по 01.09.2025",
  "ОСТАТОК НА 01.09.2025 ВСЕГО ПОПОЛНЕНИЙ ВСЕГО СПИСАНИЙ ОСТАТОК НА 01.09.2025",
  "711,42 0,00 120,00 591,42",
  "Расшифровка операций",
  "ДАТА ОПЕРАЦИИ (МСК) КАТЕГОРИЯ СУММА В ВАЛЮТЕ СЧЁТА ОСТАТОК СРЕДСТВ",
  "01.09.2025 20:35 715865 Транспорт 60,00 591,42",
  "01.09.2025 METRO TPP SANKT-PETERBU RUS. Операция по",
  "карте ****1111",
  "Продолжение на следующей странице",
  "Выписка по счёту дебетовой карты Страница 2 из 2",
  "ДАТА ОПЕРАЦИИ (МСК) КАТЕГОРИЯ СУММА В ВАЛЮТЕ СЧЁТА ОСТАТОК СРЕДСТВ",
  "31.08.2025 10:47 715865 Транспорт 60,00 651,42",
  "01.09.2025 METRO TPP",
  "SANKT-PETERBU RUS. Операция по карте ****1111",
  "Дата формирования 01.09.2025",
];

test("Sber PDF import reads the bundled document and keeps unrelated purchases until local filtering", async () => {
  const statement = await parseBankPdf(sample);
  assert.equal(statement.bank, "sber");
  assert.equal(statement.totalRows, 4);
  assert.equal(statement.skipped, 1);
  assert.deepEqual(statement.rows.map((r) => [r.date, r.time, r.amountKopecks, r.merchant]), [
    ["2026-04-06", "09:47", 285050, "Татнефть"],
    ["2026-04-05", "19:30", 120000, "FIT SERVICE"],
    ["2026-04-04", "12:45", 33000, "Магазин"],
  ]);
  assert.doesNotMatch(JSON.stringify(statement), /\b0000\b|\*{4}|отправителя|МИР|Операция по карте/);
});

test("receipt guard flags statement text without consuming the original upload", async () => {
  const data = new Uint8Array(sample);
  assert.equal(await inspectReceiptPdf(data), "statement");
  assert.equal(data.byteLength, sample.byteLength);
  const invalid = new TextEncoder().encode("%PDF-1.4\ninvalid\nstartxref\n0\n%%EOF\n");
  assert.equal(await inspectReceiptPdf(invalid), "unreadable");
  await assert.rejects(parseBankPdf(invalid), /PDF-выписка/);
  await assert.rejects(parseBankPdf(sample.subarray(0, sample.lastIndexOf("startxref"))), /сверить/);
  await assert.rejects(parseBankPdf(new Uint8Array(10 * 1024 * 1024 + 1)), /10 МБ/);
});

test("single bank receipt text is not rejected as a statement by date/sum labels", () => {
  assert.equal(isBankStatementLines([
    "Квитанция",
    "Т-Банк",
    "Дата операции: 10.12.2026 12:34",
    "Сумма операции: 2 350,40 ₽",
    "Получатель: TATNEFT AZS 147",
  ]), false);
  assert.equal(isBankStatementLines([
    "Дата операции;Дата платежа;Сумма;Описание",
    "01.12.2026;01.12.2026;1 200,00;Покупка",
  ]), true);
  assert.equal(isBankStatementLines(["Выписка по счёту дебетовой карты", "Период: декабрь"]), true);
  assert.equal(isBankStatementLines([
    "Дата операции",
    "Сумма",
    "Описание",
    "01.12.2026",
    "1 200,00",
    "Покупка",
  ]), true);
  assert.equal(isBankStatementLines([
    "Квитанция",
    "Т-Банк",
    "Дата операции",
    "Сумма",
    "Описание",
    "10.12.2026",
    "2 350,40 ₽",
  ]), false);
});

test("2025 horizontal totals, repeated headers and wrapped merchants use purchase time, not posting date", () => {
  const result = parseSberLines(columns);
  assert.equal(result.totalRows, 2);
  assert.deepEqual(result.rows.map((r) => [r.date, r.time, r.merchant]), [
    ["2025-09-01", "20:35", "METRO TPP SANKT-PETERBU RUS"],
    ["2025-08-31", "10:47", "METRO TPP SANKT-PETERBU RUS"],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /715865|1111|карте/);
});

test("March 2026 totals may put closing balance before debits and credits must not become purchases", () => {
  const statement = parseSberLines([
    ...header,
    "Владелец счёта ИТОГО ПО ОПЕРАЦИЯМ ЗА ПЕРИОД",
    "Остаток средств 1 000,00",
    "на 26.02.2026",
    "Карта МИР ****8888 Пополнение 8 102,34",
    "Остаток средств 8 001,34",
    "на 06.03.2026",
    "Дата открытия счёта 19.06.2012 Списание 1 101,00",
    "Расшифровка операций",
    "05.03.2026 19:14 172502 Перевод на карту +8 101,34 8 001,34",
    "05.03.2026 Перевод от отправителя. Операция по",
    "карте ****8888",
    "05.03.2026 19:13 178633 Возврат покупки + 1,00 -100,00",
    "05.03.2026 АЗС. Операция по карте ****8888",
    "05.03.2026 18:42 178632 Перевод с карты 1 000,00 -101,00",
    "05.03.2026 Перевод получателю. Операция по карте ****8888",
    "05.03.2026 18:41 178630 Оплата по QR-коду СБП -101,00 899,00",
    "05.03.2026 АЗС MCC 5541. Операция по карте ****8888",
  ]);
  assert.equal(statement.totalRows, 4);
  assert.equal(statement.skipped, 2);
  assert.deepEqual(statement.rows.map((r) => [r.merchant, r.direction, r.amountKopecks, r.mcc]), [
    ["АЗС", "refund", 100, undefined],
    ["АЗС", "debit", 10100, "5541"],
  ]);
});

const ozonLines = [
  "Справка о движении средств — Иван Тестовый (TEST ACCOUNT 001)",
  "Период выписки: 13.01.2026 – 16.01.2026",
  "Входящий остаток: 0.00 ₽",
  "Дата операции Документ Назначение платежа Сумма операции",
  "Российские рубли Валюта",
  "16.01.2026 12:30:45 0042 Оплата товаров/услуг на Платформе Ozon, заказ № 5. Без НДС. - 1 500.00 ₽ - 1 500.00 ₽",
  "15.01.2026 09:05:10 8 Перевод через СБП. Отправитель: Иван Тестовый + 2 060.63 ₽ + 2 060.63 ₽",
  "14.01.2026 10:00:05 7 Оплата картой. Мойка 24 - 100.00 ₽ - 100.00 ₽",
  "14.01.2026 10:00:05 6 Возврат покупки. Мойка 24 + 60.63 ₽ + 60.63 ₽",
  "13.01.2026 08:00:00 5 Перенос остатка + 1 600.00 ₽ + 1 600.00 ₽",
  "Итого зачислений за период: 3 721.26 ₽",
  "Итого списаний за период: 1 600.00 ₽",
  "Исходящий остаток: 2 121.26 ₽",
];

test("Ozon PDF parses ruble operations, verifies totals, keeps refunds and filters transfers", () => {
  const statement = parseBankPdfLines(ozonLines);
  assert.equal(statement.bank, "ozon");
  assert.equal(statement.totalRows, 5);
  assert.equal(statement.skipped, 2);
  assert.deepEqual(statement.rows.map((r) => [r.date, r.time, r.merchant, r.direction, r.amountKopecks]), [
    ["2026-01-16", "12:30:45", "Ozon", "debit", 150000],
    ["2026-01-14", "10:00:05", "Мойка 24", "debit", 10000],
    ["2026-01-14", "10:00:05", "Мойка 24", "refund", 6063],
  ]);
  assert.equal(parseOzonLines(ozonLines).rows[0]?.reference, "0042");
  assert.throws(() => parseOzonLines(ozonLines.map((line) =>
    line.includes("Итого списаний") ? "Итого списаний за период: 9 999.00 ₽" : line)), /Озон Банка/);
  assert.throws(() => parseOzonLines(ozonLines.map((line) =>
    line.includes("16.01.2026") ? line.replace(" - 1 500.00 ₽ - 1 500.00 ₽", " - 1 500.00 $ - 1 500.00 ₽") : line)), /в рублях/);
  assert.throws(() => parseOzonLines(ozonLines.map((line) =>
    line.includes("16.01.2026") ? line.replace("16.01.2026 12:30:45", "31.02.2026 12:30:45") : line)), /Озон Банка/);
});

const yandexCardLines = [
  "Выписка по договору Исх. № 202601160000002",
  "«Банковский счёт» (далее — «Договор»).",
  "Входящий остаток на 30.12.2025 1 000,00 ₽",
  "Описание операции Дата и время Дата Карта Сумма в валюте Сумма в валюте",
  "операции обработки операции Договора",
  "МСК МСК",
  "Оплата товаров и услуг АЗС Лукойл 30.12.2025 01.01.2026 *6839 –1 500,00 ₽ –1 500,00 ₽",
  "в 03:56",
  "Входящий перевод СБП, Иван 14.01.2026 14.01.2026 +2 060,63 ₽ +2 060,63 ₽",
  "Тестовый И., +7 900 000-00-00, Т- в 11:33",
  "Банк",
  "Возврат покупки BORK 14.01.2026 14.01.2026 *6839 +500,00 ₽ +500,00 ₽",
  "в 12:10",
  "Перевод между счетами одного 14.01.2026 14.01.2026 –60,63 ₽ –60,63 ₽",
  "клиента в 11:33",
  "Оплата СБП QR (AVITO) 16.01.2026 16.01.2026 –94,00 ₽ –94,00 ₽",
  "в 23:53",
  "Оплата товаров и услуг BORK 16.01.2026 16.01.2026 *6839 –1 000,00 ₽ –1 000,00 ₽",
  "в 10:00",
  "Исходящий остаток за 16.01.2026 906,00 ₽",
  "Всего расходных операций –2 654,63 ₽",
  "Всего приходных операций +2 560,63 ₽",
  "С уважением,",
];

const yandexDepositLines = [
  "Выписка по договору Исх. № 202601160000001",
  "«Договор банковского вклада до востребования для физических лиц",
  '"Сейв"» (далее — «Договор»).',
  "Входящий остаток на 13.01.2026 0,00 ₽",
  "Описание операции Дата операции Сумма в валюте",
  "МСК Договора",
  "Капитализация процентов 13.01.2026 +42,03 ₽",
  "Перевод между счетами одного клиента 14.01.2026 +3 500,00 ₽",
  "Исходящий перевод СБП, Иван Тестовый И., +7 900 000-00-00 15.01.2026 –3 000,00 ₽",
  "Описание операции Дата операции Сумма в валюте",
  "МСК Договора",
  "Капитализация процентов 16.01.2026 +1 457,97 ₽",
  "Исходящий остаток за 16.01.2026 2 000,00 ₽",
  "Итого списаний –3 000,00 ₽",
  "Итого зачислений +5 000,00 ₽",
  "С уважением,",
];

test("Yandex Pay PDF parses card and deposit statements, refunds, times and totals", () => {
  const statement = parseBankPdfLines(yandexCardLines);
  assert.equal(statement.bank, "yandex_pay");
  assert.equal(statement.totalRows, 6);
  assert.equal(statement.skipped, 2);
  assert.deepEqual(statement.rows.map((r) => [r.date, r.time, r.merchant, r.direction, r.amountKopecks]), [
    ["2025-12-30", "03:56", "АЗС Лукойл", "debit", 150000],
    ["2026-01-14", "12:10", "BORK", "refund", 50000],
    ["2026-01-16", "23:53", "AVITO", "debit", 9400],
    ["2026-01-16", "10:00", "BORK", "debit", 100000],
  ]);
  assert.doesNotMatch(JSON.stringify(statement), /6839|\*6839/);
  assert.throws(() => parseYandexLines(yandexCardLines.map((line) =>
    line.includes("Всего расходных") ? "Всего расходных операций –9 999,00 ₽" : line)), /Яндекс Пэй/);
  assert.throws(() => parseYandexLines(yandexCardLines.map((line) =>
    line.includes("Оплата товаров и услуг BORK") ? line.replaceAll("₽", "$") : line)), /в рублях/);

  const deposit = parseYandexLines(yandexDepositLines);
  assert.equal(deposit.bank, "yandex_pay");
  assert.equal(deposit.totalRows, 4);
  assert.equal(deposit.skipped, 4);
  assert.deepEqual(deposit.rows, []);
  assert.equal(parseBankPdfLines(yandexDepositLines).bank, "yandex_pay");
});

test("Ozon refunds to card are kept as refunds instead of being filtered as transfers", () => {
  const statement = parseBankPdfLines([
    "Справка о движении средств — Иван Тестовый (TEST ACCOUNT 001)",
    "Период выписки: 13.01.2026 – 16.01.2026",
    "Входящий остаток: 0.00 ₽",
    "Дата операции Документ Назначение платежа Сумма операции",
    "Российские рубли Валюта",
    "16.01.2026 12:30:45 0042 Оплата картой. Мойка 24 - 100.00 ₽ - 100.00 ₽",
    "15.01.2026 09:05:10 0041 Возврат на карту + 100.00 ₽ + 100.00 ₽",
    "Итого зачислений за период: 100.00 ₽",
    "Итого списаний за период: 100.00 ₽",
    "Исходящий остаток: 0.00 ₽",
  ]);
  assert.equal(statement.bank, "ozon");
  assert.equal(statement.skipped, 0);
  assert.deepEqual(statement.rows.map((r) => [r.direction, r.amountKopecks]), [
    ["debit", 10000],
    ["refund", 10000],
  ]);
});

test("bank detection ignores Sber wording inside Ozon and Yandex Pay operation descriptions", () => {
  const marker = "Выписка по счёту дебетовой карты. Расшифровка операций.";
  const ozon = ozonLines.map((line) =>
    line.includes("Мойка 24") ? line.replace("Мойка 24", `${marker} Мойка 24`) : line);
  assert.equal(parseBankPdfLines(ozon).bank, "ozon");
  const yandex = yandexCardLines.map((line) =>
    line.includes("Оплата товаров и услуг АЗС Лукойл") ? line.replace("АЗС Лукойл", `${marker} АЗС Лукойл`) : line);
  assert.equal(parseBankPdfLines(yandex).bank, "yandex_pay");
});

test("reject missing rows, credit/debit gaps even when the net matches, corrupted dates and unsupported documents", () => {
  for (const [from, to] of [
    ["0,00 120,00", "10,00 130,00"],
    ["591,42", "591,43"],
    ["31.08.2025 10:47", "31.09.2025 10:47"],
    ["31.08.2025 10:47", "31.08.2025 25:47"],
    ["60,00 591,42", "60,00"],
    ["Выписка по счёту дебетовой карты", "Выписка по счёту кредитной карты"],
    ["РОССИЙСКИЙ РУБЛЬ", "ДОЛЛАР США"],
    ["СберБанк", "Банк"],
  ] as const) {
    assert.throws(() => parseSberLines(columns.map((line) => line.replace(from, to))), /выписку|выписка/);
  }
  assert.throws(() => parseSberLines(columns.slice(0, 11)), /сверить/);
  assert.throws(() => parseSberLines(columns.slice(0, 15)), /сверить/);
  assert.throws(() => parseSberLines([]), /PDF-выписка/);
});
