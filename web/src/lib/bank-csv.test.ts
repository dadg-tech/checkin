import assert from "node:assert/strict";
import test from "node:test";
import { parseBankCsv } from "./bank-csv.ts";

const read = (text: string) => parseBankCsv(new TextEncoder().encode(text));
const old = "Дата операции;Дата платежа;Номер карты;Статус;Сумма операции;Валюта операции;Сумма платежа;Валюта платежа;Кэшбэк;Категория;MCC;Описание";

test("T-Bank uses account kopecks and purchase time, preserving two separate parking payments", () => {
  const statement = read(`\ufeff${old}\r
03.11.2026 9:42:13;04.11.2026;*0000;OK;-1,23;EUR;-150,00;RUB;10;Парковки;7523;"Паркинг; ""Центр""
Казань"\r
03.11.2026 19:42:13;04.11.2026;*0000;OK;-150,00;RUB;-150,00;RUB;10;Парковки;7523;Паркинг\r
`);
  assert.equal(statement.bank, "tbank");
  assert.equal(statement.totalRows, 2);
  assert.equal(statement.skipped, 0);
  assert.deepEqual(statement.rows[0], {
    date: "2026-11-03", time: "09:42:13", direction: "debit", amountKopecks: 15000,
    mcc: "7523", merchant: 'Паркинг; "Центр" Казань', categoryHint: "Парковки",
  });
  assert.equal(statement.rows[1]?.time, "19:42:13");
});

test("T-Bank new CSV uses settled operations, merchant labels and separate refunds", () => {
  const header = "Имя счёта;Номер карты;Дата операции;Сумма операции;Валюта операции;Сумма в валюте счёта;Валюта счёта;Статус;Категория по-умолчанию;Ваша категория;MCC;Описание;Сообщение;Округление;Сумма операции с округлением;Бонусы (включая кэшбэк);Учёт в аналитике";
  const statement = read(`${header}
Тест;*0000;11.12.2026 15:00:00;-2850,50;RUB;-2850,50;RUB;Ок;Заправки;АЗС;5541;TATNEFT;Секрет;0,50;-2851,00;28;Да
Тест;*0000;11.12.2026 15:05:00;0,50;RUB;0,50;RUB;Ок;Возврат;;5541;TATNEFT;;0;0,50;0;Да
Тест;*0000;11.12.2026 15:08:00;-2850;RUB;-2850;RUB;Отменена;Заправки;;5541;LUKOIL;;0;-2850;0;Да
Тест;*0000;11.12.2026 15:10:00;50;RUB;50;RUB;Ок;Пополнения;;;Личные данные;;0;50;0;Нет
Тест;*0000;11.12.2026 15:20:00;-50;RUB;-50;RUB;Ок;Переводы;;;Личные данные;;0;-50;0;Нет
Тест;*0000;11.12.2026 15:30:00;-999;RUB;-999;RUB;Ок;Продукты;;5411;Магазин;;0;-999;0;Да`);
  assert.equal(statement.skipped, 3);
  assert.equal(statement.rows[0]?.categoryHint, "АЗС");
  assert.deepEqual(statement.rows.map(({merchant, direction, amountKopecks}) => [merchant, direction, amountKopecks]), [
    ["TATNEFT", "debit", 285050], ["TATNEFT", "refund", 50], ["Магазин", "debit", 99900],
  ]);
  assert.doesNotMatch(JSON.stringify(statement), /Личные|Секрет|0000/);
});

test("Alfa split columns handle preamble, RUR, masks and embedded MCC", () => {
  const statement = read(String.raw`История операций
Тип счёта;Номер счета;Валюта;Дата операции;Референс проводки;Описание операции;Приход;Расход;
Текущий;40817810000000000001;RUR;19.01.26;CRD_1AA11A;644300++++++1234 1234\RUS\KAZAN\TATNEFT 20.01.26 19.01.26 2450.00 RUR MCC5541;0;2450;
Текущий;40817810000000000001;RUR;20.01.26;CRD_1BB11B;Зарплата;5000;0;
Текущий;40817810000000000001;RUR;21.01.26;CRD_1CC11C;ПЕРЕВОД СБП;0;1200;`);
  assert.equal(statement.bank, "alfa");
  assert.equal(statement.skipped, 2);
  assert.deepEqual(statement.rows, [{
    date: "2026-01-19", direction: "debit", amountKopecks: 245000, merchant: "TATNEFT",
    mcc: "5541", reference: "CRD_1AA11A",
  }]);
});

test("Alfa movements distinguish positive purchases, credits and explicit refunds", () => {
  const statement = read(`Дата операции,Дата проводки,Описание,Сумма,Валюта,Статус,Категория,Тип операции
10.01.2026,11.01.2026,АВТОДОР,"1 234,56",RUB,Исполнено,Транспорт,Списание
11.01.2026,12.01.2026,АВТОДОР,"12,01",RUB,Исполнено,Возврат,Пополнение
12.01.2026,13.01.2026,АВТОДОР,500,RUB,В обработке,Транспорт,Списание
13.01.2026,14.01.2026,АВТОДОР,500,RUB,Исполнено,Транспорт,Пополнение`);
  assert.equal(statement.bank, "alfa");
  assert.deepEqual(statement.rows.map(({date, direction, amountKopecks}) => [date, direction, amountKopecks]), [
    ["2026-01-10", "debit", 123456], ["2026-01-11", "refund", 1201],
  ]);
});

test("CP1251 exports keep Russian headers and merchant", () => {
  const text = "Дата операции;Описание;Сумма;Валюта;Категория;Статус\n12.12.2026;Мойка;-60,01;RUB;Авто;OK";
  const bytes = Uint8Array.from([...text].map((s) => s.charCodeAt(0) - (/[А-Яа-я]/.test(s) ? 0x350 : 0)));
  const statement = parseBankCsv(bytes);
  assert.equal(statement.rows[0]?.merchant, "Мойка");
  assert.equal(statement.rows[0]?.amountKopecks, 6001);
});

test("T-Bank card credits with a purchase MCC can be refunds even without a refund memo", () => {
  const statement = read(`${old}
01.02.2026;;*0000;OK;500;RUB;500;RUB;0;Заправки;5541;TATNEFT
01.02.2026;;*0000;OK;250;RUB;250;RUB;0;Пополнения;5541;TATNEFT
01.02.2026;;*0000;OK;250;RUB;250;RUB;0;Прочее;;Непонятный доход
01.02.2026;;*0000;OK;250;RUB;250;RUB;0;Прочее;6011;Банкомат`);
  assert.equal(statement.skipped, 3);
  assert.equal(statement.rows[0]?.direction, "refund");
  assert.equal(statement.rows[0]?.amountKopecks, 50000);
});

test("unexpected statuses warn and sensitive or failed operations do not leak into the preview", () => {
  const statement = read(`${old}
01.02.2026;;*0000;Проверить;-100;RUB;-100;RUB;0;Прочее;;Кофе
01.02.2026;;*0000;OK;-100;RUB;-100;RUB;0;Прочее;;Код подтверждения 1234
01.02.2026;;*0000;OK;-100;RUB;-100;RUB;0;Прочее;4829;Имя Ф.
01.02.2026;;*0000;OK;-100;RUB;-100;RUB;0;Прочее;;Мойка MIR0000 +7 (921) 123-45-67
01.02.2026;;*0000;OK;-100;RUB;-100;RUB;0;Прочее;;Отклонено Мойка
01.02.2026;;*0000;OK;-100;RUB;-100;RUB;0;Прочее;;СБП перевод на карту`);
  assert.deepEqual(statement.rows.map((r) => r.merchant), ["Мойка"]);
  assert.equal(statement.warnings.length, 1);
});

test("do not guess unsupported amounts, currencies, statuses, dates or file structure", () => {
  const statement = read(`${old}
01.02.2026;;*0000;OK;-250,001;RUB;-250,001;RUB;0;Прочее;;Мойка
01.02.2026;;*0000;OK;-250;USD;-250;USD;0;Прочее;;Мойка
31.02.2026;;*0000;OK;-250;RUB;-250;RUB;0;Прочее;;Мойка
01.02.2026;;*0000;UNKNOWN;-250;RUB;-250;RUB;0;Прочее;;Мойка
01.02.2026;;*0000;OK;-250;RUB;-250;RUB;0;Прочее;;Мойка *0000 Баланс 9000 ₽`);
  assert.equal(statement.skipped, 4);
  assert.ok(statement.warnings.length);
  assert.equal(statement.rows[0]?.merchant, "Мойка");
  assert.throws(() => read("Дата;Сумма;Описание\n11.12.26;1000;Магазин"));
  assert.throws(() => read(`${old}\n"Магазин`));
  assert.throws(() => read("Дата операции;Описание;Сумма\n2026-01-02;АЗС;100"));
});

test("length and transaction count limits are applied before import", () => {
  assert.throws(() => parseBankCsv(new Uint8Array(10 * 1024 * 1024 + 1)), /10 МБ/);
  const header = "Дата операции;Описание;Сумма;Валюта;Категория;Статус\n";
  assert.throws(() => read(header + "01.02.26;Мойка;0;RUB;Авто;Ок\n".repeat(20_001)), /20 000/);
});

test("VTB CSV reads the account-currency amount, keeps refunds and drops transfers, failures and non-RUB rows", () => {
  const header = "Номер карты/счета/договора;Дата операции;Дата обработки;Сумма операции;Валюта операции;Сумма пересчитанная в валюте счета;Валюта счета;Описание;Статус";
  const statement = read(`Начало периода;2026-02-01
Конец периода;2026-02-28

Выписка по счету/карте;Номер
Дебетовая карта;'462235******0069

Валюта;Баланс на конец периода;Поступление;Списание;Заблокировано
RUR;82 604,01;0,00;-6 115,00;0,00

${header}
'462235******0069;2026-02-06 00:00:00;2026-02-07 00:00:00;-45,00;EUR;-4 515,00;RUR;Оплата товаров и услуг. BOOKING.COM AMSTERDAM NLD;Исполнено
'462235******0069;2026-02-08 00:00:00;2026-02-09 00:00:00;-1 600,00;RUR;-1 600,00;RUR;Оплата товаров и услуг. VKUSVILL MOSCOW RUS;Исполнено
'462235******0069;2026-02-10 00:00:00;2026-02-11 00:00:00;250,00;RUR;250,00;RUR;Возврат покупки. VKUSVILL MOSCOW RUS;Исполнено
'462235******0069;2026-02-11 00:00:00;2026-02-12 00:00:00;5 000,00;RUR;5 000,00;RUR;Пополнение карты;Исполнено
'462235******0069;2026-02-12 00:00:00;2026-02-13 00:00:00;-900,00;RUR;-900,00;RUR;Оплата товаров и услуг. АЗС;Отклонено
'462235******0069;2026-02-13 00:00:00;2026-02-14 00:00:00;-300,00;RUR;-300,00;RUR;Перевод на карту;Исполнено
'462235******0069;2026-02-14 00:00:00;2026-02-15 00:00:00;-500,00;USD;-500,00;USD;Оплата товаров и услуг. SHOP;Исполнено
'462235******0069;2026-02-15 00:00:00;2026-02-16 00:00:00;abc;RUB;abc;RUB;Оплата товаров и услуг. SHOP;Исполнено`);
  assert.equal(statement.bank, "vtb");
  assert.equal(statement.totalRows, 8);
  assert.equal(statement.skipped, 5);
  assert.equal(statement.warnings.length, 1);
  assert.deepEqual(statement.rows.map((r) => [r.date, r.merchant, r.direction, r.amountKopecks]), [
    ["2026-02-06", "BOOKING.COM AMSTERDAM NLD", "debit", 451500],
    ["2026-02-08", "VKUSVILL MOSCOW RUS", "debit", 160000],
    ["2026-02-10", "VKUSVILL MOSCOW RUS", "refund", 25000],
  ]);
  assert.doesNotMatch(JSON.stringify(statement), /0069|462235/);
});

test("debit and credit amounts use the operation currency, not the account currency", () => {
  const statement = read(`Дата операции;Описание;Дебет;Кредит;Валюта операции;Валюта счета;Статус
05.12.2026;Магазин;10,50;0;USD;RUB;Исполнено
06.12.2026;Мойка;500,00;0;RUB;RUB;Исполнено`);
  assert.equal(statement.totalRows, 2);
  assert.equal(statement.skipped, 1);
  assert.deepEqual(statement.rows.map((r) => [r.date, r.merchant, r.amountKopecks]), [
    ["2026-12-06", "Мойка", 50000],
  ]);
});

test("Raiffeisen CSV recognizes the bank marker, refunds, failed and foreign rows", () => {
  const statement = read(`АО «Райффайзенбанк»
Выписка по счету/карте за период 01.12.2026 - 31.12.2026
Дата операции;Описание операции;Сумма операции;Валюта операции;Тип операции;Статус;MCC
05.12.2026;АЗС Лукойл;2 850,50;RUB;Списание;Исполнено;5541
06.12.2026;Возврат покупки АЗС Лукойл;500,00;RUB;Возврат;Исполнено;5541
07.12.2026;Перевод на карту;10 000,00;RUB;Списание;Исполнено;
08.12.2026;Пополнение счета;5 000,00;RUB;Пополнение;Исполнено;
09.12.2026;Оплата картой;700,00;RUB;Списание;Отклонено;
10.12.2026;Оплата картой;20,00;USD;Списание;Исполнено;
11.12.2026;Мойка;600,00;RUB;Списание;Исполнено;7542
12.12.2026;Оплата картой;abc;RUB;Списание;Исполнено;`);
  assert.equal(statement.bank, "raiffeisen");
  assert.equal(statement.totalRows, 8);
  assert.equal(statement.skipped, 5);
  assert.equal(statement.warnings.length, 1);
  assert.deepEqual(statement.rows.map((r) => [r.date, r.merchant, r.direction, r.amountKopecks, r.mcc]), [
    ["2026-12-05", "АЗС Лукойл", "debit", 285050, "5541"],
    ["2026-12-06", "АЗС Лукойл", "refund", 50000, "5541"],
    ["2026-12-11", "Мойка", "debit", 60000, "7542"],
  ]);
});
