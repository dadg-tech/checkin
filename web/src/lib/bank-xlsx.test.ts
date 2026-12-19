import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { parseBankTable } from "./bank-table.ts";
import { parseBankXlsx } from "./bank-xlsx.ts";

test("Excel dates and separate fractional times are independent of posting date", () => {
  const result = parseBankTable([
    ["История операций"],
    ["Дата проводки", "Дата операции", "Время", "Тип движения", "Сумма", "Валюта", "Описание", "Статус"],
    ["46042", "46041.5", "", "Списание", "2500.01", "RUB", "АЗС", "Успешно"],
    ["46042", "46041", "0.75", "Возврат", "11.15", "RUB", "АЗС", "Успешно"],
    ["46042", "46041", "", "Неизвестно", "10", "RUB", "АЗС", "Успешно"],
  ], true);
  assert.deepEqual(result.rows, [
    { date: "2026-01-19", time: "12:00:00", amountKopecks: 250001, direction: "debit", merchant: "АЗС" },
    { date: "2026-01-19", time: "18:00:00", amountKopecks: 1115, direction: "refund", merchant: "АЗС" },
  ]);
  assert.equal(result.skipped, 1);
  assert.ok(result.warnings.length);
});

test("reject invalid archives, missing sheets and XML declarations with external entities", async () => {
  await assert.rejects(parseBankXlsx(strToU8("not a zip")), /Excel/);
  await assert.rejects(parseBankXlsx(zipSync({ "unrelated.xml": strToU8("<sheet/>") })), /Excel/);
  const xml = '<!DOCTYPE worksheet [<!ENTITY a SYSTEM "file:///no-such-file">]><worksheet/>';
  await assert.rejects(parseBankXlsx(zipSync({ "xl/worksheets/sheet1.xml": strToU8(xml) })), /Excel/);
});

test("Raiffeisen Excel statements keep signed refunds and filter transfers and foreign currency", () => {
  const statement = parseBankTable([
    ["АО «Райффайзенбанк»", "Выписка по счету"],
    ["Дата операции", "Описание операции", "Сумма", "Валюта", "Статус", "Категория", "MCC"],
    ["05.12.2026", "АЗС Лукойл", "-2 500,00", "RUB", "Исполнено", "Заправки", "5541"],
    ["06.12.2026", "Возврат покупки АЗС Лукойл", "300,00", "RUB", "Исполнено", "Возврат", "5541"],
    ["07.12.2026", "Перевод на карту", "-1 000,00", "RUB", "Исполнено", "Переводы", ""],
    ["08.12.2026", "Оплата картой", "-50,00", "USD", "Исполнено", "", ""],
  ], true);
  assert.equal(statement.bank, "raiffeisen");
  assert.equal(statement.totalRows, 4);
  assert.equal(statement.skipped, 2);
  assert.deepEqual(statement.rows.map((r) => [r.merchant, r.direction, r.amountKopecks, r.mcc]), [
    ["АЗС Лукойл", "debit", 250000, "5541"],
    ["АЗС Лукойл", "refund", 30000, "5541"],
  ]);
});

test("VTB Excel headers are recognized as VTB", () => {
  const statement = parseBankTable([
    ["Выписка по счету/карте"],
    ["Номер карты/счета/договора", "Дата операции", "Сумма операции", "Валюта операции",
      "Сумма пересчитанная в валюте счета", "Валюта счета", "Описание", "Статус"],
    ["'462235******0069", "2026-02-06 00:00:00", "-45,00", "EUR", "-4 515,00", "RUR",
      "Оплата товаров и услуг. BOOKING.COM AMSTERDAM NLD", "Исполнено"],
  ], true);
  assert.equal(statement.bank, "vtb");
  assert.equal(statement.rows[0]?.amountKopecks, 451500);
  assert.equal(statement.rows[0]?.merchant, "BOOKING.COM AMSTERDAM NLD");
});

test("cap both compressed and decompressed workbook sizes before reading XML", async () => {
  await assert.rejects(parseBankXlsx(new Uint8Array(10 * 1024 * 1024 + 1)), /Слишком большая/);
  const data = zipSync({ "xl/worksheets/sheet1.xml": strToU8("<worksheet/>") }, { level: 0 });
  const directory = data.findIndex((n, i) =>
    n === 80 && data[i + 1] === 75 && data[i + 2] === 1 && data[i + 3] === 2);
  // Simulate a central directory claiming a 17 MiB worksheet without allocating it.
  new DataView(data.buffer).setUint32(directory + 24, 17 * 1024 * 1024, true);
  await assert.rejects(parseBankXlsx(data), /Слишком большая/);
});
