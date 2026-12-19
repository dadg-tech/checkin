import assert from "node:assert/strict";
import test from "node:test";
import { csvColumnLabel, csvHeaderError, csvRowError } from "./csv-messages.ts";

test("translates parser labels and carries the file currency through", () => {
  assert.equal(csvColumnLabel("Дата расхода", "en"), "Expense date");
  assert.equal(csvColumnLabel("Сумма, RUB", "en"), "Amount, RUB");
  assert.equal(csvColumnLabel("Сумма, CHF", "en"), "Amount, CHF");
  assert.equal(csvColumnLabel("Сумма, коп.", "en"), "Amount, kopecks");
  assert.equal(csvColumnLabel("Exchange rate (millionths)", "en"), "Exchange rate (millionths)");
  assert.equal(csvColumnLabel("Сумма, CHF", "ru"), "Сумма, CHF");
  assert.equal(csvColumnLabel("", "en"), "");
});

test("translates row diagnostics and keeps the original diagnostic available", () => {
  const category = {
    row: 6,
    field: "Категория",
    message: "Неизвестная категория. Подойдут «Топливо», «Сервис», «Мойка», «Парковка», «Страховка» или «Другое».",
  };
  assert.deepEqual(csvRowError(category, "en"), {
    row: 6,
    field: "Category",
    message: "Unknown category. Use fuel, service, wash, parking, insurance, tires, or other.",
  });
  assert.deepEqual(csvRowError(category, "ru"), category);
  assert.deepEqual(csvRowError({ row: 7, field: "Сумма", message: "Укажите положительную сумму в валюте машины, например 1250.50. Допустимо до двух знаков после запятой." }, "en"), {
    row: 7,
    field: "Amount",
    message: "Enter a positive amount in the currency of the amount column, with up to two decimal places, for example 1250.50.",
  });
  assert.equal(csvRowError({ row: 8, field: "Возврат", message: "Максимальная длина — 500 символов." }, "en").message, "Use no more than 500 characters.");
  const unknown = { row: 9, field: "__proto__", message: "Пользовательский текст" };
  assert.deepEqual(csvRowError(unknown, "en"), {
    ...unknown,
    message: "Check this row against the sample spreadsheet.",
  });
  assert.equal(unknown.message, "Пользовательский текст");
  assert.equal(csvRowError(unknown, "ru"), unknown);
});

test("translates header diagnostics using the car ledger and preserves raw header text", () => {
  const missing = "Добавьте или переименуйте колонку «amount_<ISO>».";
  assert.equal(csvHeaderError(missing, "RUB", "en"), "Add or rename a column to amount_rub.");
  assert.equal(csvHeaderError(missing, "EUR", "en"), "Add or rename a column to amount_eur.");
  assert.equal(csvHeaderError(missing, "EUR", "ru"), missing);
  assert.equal(csvHeaderError("Добавьте или переименуйте колонку «Дата».", "EUR", "en"), "Add or rename a column to date.");
  assert.equal(csvHeaderError("Добавьте или переименуйте колонку «Категория».", "EUR", "en"), "Add or rename a column to category.");
  assert.equal(csvHeaderError("Оставьте одну колонку для поля «Сумма, EUR».", "EUR", "en"), "Keep only one column for “Amount, EUR”.");
  assert.equal(csvHeaderError("Оставьте одну колонку для поля «».", "EUR", "en"), "Remove the duplicate encoding column.");
  assert.equal(csvHeaderError("Оставьте расходы одной машины и уберите колонку с её названием.", "RUB", "en"), "Keep expenses for one car and remove the car name column.");
  assert.equal(csvHeaderError("Include all three exchange columns.", "EUR", "en"), "Include all three exchange columns (exchange_currency, exchange_amount_minor, and exchange_rate_micros).");

  const header = "пробег\n«в милях»";
  const unknownUnit = `Колонка «${header}» содержит неизвестную валюту или единицу. Подготовьте данные в валюте машины, километрах и литрах по образцу.`;
  assert.equal(csvHeaderError(unknownUnit, "GBP", "en"), `Column “${header}” contains an unknown currency or unit. Follow the sample and use GBP, kilometers, and liters.`);
  assert.equal(csvHeaderError(unknownUnit, "GBP", "ru"), unknownUnit);
  assert.equal(csvHeaderError("Неизвестная ошибка заголовка.", "GBP", "en"), "Check the column headers against the sample spreadsheet.");
  assert.equal(csvHeaderError("Unsupported currency: amount_Другое", "EUR", "en"), "Unsupported currency: amount_Другое");
  assert.equal(csvHeaderError("Валюта файла не совпадает с валютой автомобиля. Требуется amount_gbp.", "EUR", "en"), "The file currency does not match the car's ledger currency. Use the amount_gbp column.");
});
