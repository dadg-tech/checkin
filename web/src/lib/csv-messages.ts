import type { CsvImportRowError } from "@shared/types";
import { language, type Language } from "./i18n.ts";
import { englishValidationMessage, hasCyrillic } from "./validation-messages.ts";

// The preview API sends display strings. Match its exact labels and messages
// so CSV headers and cell values stay verbatim.
const labels = new Map<string, string>([
  ["Дата расхода", "Expense date"],
  ["Категория", "Category"],
  ["Сумма", "Amount"],
  ["Сумма, коп.", "Amount, kopecks"],
  ["Объём, л", "Volume, L"],
  ["Пробег, км", "Odometer, km"],
  ["Описание", "Description"],
  ["Источник", "Source"],
  ["Полный бак", "Full tank"],
  ["Пропуск заправки", "Missed fill-up"],
  ["Точность даты", "Date precision"],
  ["Состояние бака", "Tank status"],
  ["Подкатегория", "Subcategory"],
  ["ID операции", "Transaction ID"],
  ["Позиции", "Line items"],
  ["Исходный расход", "Original expense"],
  ["Причина возврата", "Refund reason"],
  ["Связи", "Links"],
  ["Номер машины в Чек-ине", "Car ID in Check-in"],
  ["Валюта", "Currency"],
  ["Единица пробега", "Distance unit"],
  ["Единица объёма", "Volume unit"],
  ["Колонки", "Columns"],
  ["Автомобиль", "Car"],
  ["Пробег", "Odometer"],
  ["Объём", "Volume"],
  ["Дата", "Date"],
  ["Возврат", "Refund"],
  ["Расход", "Expense"],
]);

const rowMessages = new Map<string, string>([
  ["Число колонок в строке не совпадает с заголовком. Если в комментарии есть запятая или точка с запятой, возьмите текст в кавычки.", "This row has a different number of columns than the header. Wrap comments containing commas or semicolons in double quotes."],
  ["Номер машины не совпадает. Оставьте только записи выбранного автомобиля.", "The car ID does not match. Keep only records for the selected car."],
  ["Неизвестная единица. Укажите пробег в километрах и единицу «км».", "Unknown distance unit. Enter the odometer reading in kilometers and use km as the unit."],
  ["Неизвестная единица. Укажите объём в литрах и единицу «л».", "Unknown volume unit. Enter the volume in liters and use l as the unit."],
  ["Валюта не соответствует колонке суммы.", "The currency does not match the amount column."],
  ["Неверная дата. Укажите существующую дату в формате ГГГГ-ММ, ГГГГ-ММ-ДД или ДД.ММ.ГГГГ.", "Enter a valid date in YYYY-MM, YYYY-MM-DD, or DD.MM.YYYY format."],
  ["Неизвестная категория. Подойдут «Топливо», «Сервис», «Мойка», «Парковка», «Страховка» или «Другое».", "Unknown category. Use fuel, service, wash, parking, insurance, tires, or other."],
  ["Не указана сумма. Введите число больше нуля.", "The amount is missing. Enter a number greater than zero."],
  ["Укажите положительное целое число копеек без знака валюты.", "Enter a positive whole number of kopecks without a currency symbol."],
  ["Укажите положительную сумму в валюте машины, например 1250.50. Допустимо до двух знаков после запятой.", "Enter a positive amount in the currency of the amount column, with up to two decimal places, for example 1250.50."],
  ["Проверьте размер расхода. Допустимо до 100 000 000.", "The expense amount can be at most 100,000,000 in the currency of the amount column."],
  ["Проверьте исходную сумму и курс.", "Check the original amount and exchange rate."],
  ["Укажите day или month.", "Use day or month."],
  ["Укажите full, partial или unknown.", "Use full, partial, or unknown."],
  ["Позиции должны быть корректным JSON-списком.", "Line items must be a valid JSON array."],
  ["Укажите положительный ID исходного расхода.", "Enter a positive ID for the original expense."],
  ["Связи должны быть корректным JSON-списком.", "Links must be a valid JSON array."],
  ["Литры относятся только к заправке. Исправьте категорию или очистите поле.", "Fuel volume applies only to fuel expenses. Change the category or clear the field."],
  ["Укажите объём в литрах от 0,001 до 9 999,999. Допустимо до трёх знаков после запятой.", "Enter a volume from 0.001 to 9,999.999 liters, with up to three decimal places."],
  ["Укажите целое число километров от 1 до 9 999 999.", "Enter a whole number of kilometers from 1 to 9,999,999."],
  ["Оставьте поле пустым или укажите: вручную, чек, фото или голос.", "Leave the source blank or use manual, qr, photo, or voice."],
  ["Напишите «да» для полного бака или «нет» для неполного.", "Enter yes for a full tank or no for a partial tank."],
  ["Напишите «да», если пропустили прошлую заправку, иначе «нет».", "Enter yes if you missed the previous fill-up, or no otherwise."],
  ["Сократите комментарий до 500 символов.", "Shorten the comment to 500 characters or fewer."],
  ["Оставьте поле пустым или укажите: вручную, чек, фото, голос или банк.", "Leave the source blank or use manual, qr, photo, voice, or bank."],
  ["Не удалось прочитать строку. Проверьте значения по образцу таблицы.", "Could not read this row. Check its values against the sample spreadsheet."],
]);

export function csvColumnLabel(label: string, lang: Language = language): string {
  if (lang === "ru") return label;
  const amount = /^Сумма, ([A-Z]{3})$/u.exec(label);
  return amount ? `Amount, ${amount[1]}` : labels.get(label) ?? label;
}

export function englishCsvRowMessage(message: string): string | undefined {
  return rowMessages.get(message) ?? englishValidationMessage(message);
}

export function csvRowError(error: CsvImportRowError, lang: Language = language): CsvImportRowError {
  if (lang === "ru") return error;
  return {
    ...error,
    field: error.field && csvColumnLabel(error.field, lang),
    message: englishCsvRowMessage(error.message) ??
      (hasCyrillic(error.message) ? "Check this row against the sample spreadsheet." : error.message),
  };
}

export function csvImportRowSummary(errors: CsvImportRowError[]): string | undefined {
  const first = errors[0];
  if (!first) return undefined;
  const detail = csvRowError(first, "en").message;
  return errors.length === 1
    ? `Error in row ${first.row}: ${detail}`
    : `${errors.length} errors found. First error (row ${first.row}): ${detail}`;
}

export function csvHeaderError(message: string, ledger: string | undefined, lang: Language = language): string {
  if (lang === "ru") return message;
  switch (message) {
    case "Оставьте расходы одной машины и уберите колонку с её названием.":
      return "Keep expenses for one car and remove the car name column.";
    case "Добавьте или переименуйте колонку «Дата».":
      return "Add or rename a column to date.";
    case "Добавьте или переименуйте колонку «Категория».":
      return "Add or rename a column to category.";
    case "Добавьте или переименуйте колонку «amount_<ISO>».":
      return `Add or rename a column to amount_${ledger?.toLowerCase() ?? "<ISO>"}.`;
    case "Include all three exchange columns.":
      return "Include all three exchange columns (exchange_currency, exchange_amount_minor, and exchange_rate_micros).";
  }

  const duplicate = /^Оставьте одну колонку для поля «([^»]*)»\.$/u.exec(message);
  if (duplicate) {
    const label = csvColumnLabel(duplicate[1]!, lang);
    return label ? `Keep only one column for “${label}”.` : "Remove the duplicate encoding column.";
  }
  const unknownUnit = /^Колонка «([\s\S]*)» содержит неизвестную валюту или единицу\. Подготовьте данные в валюте машины, километрах и литрах по образцу\.$/u.exec(message);
  if (unknownUnit) {
    return `Column “${unknownUnit[1]}” contains an unknown currency or unit. Follow the sample and use ${ledger ?? "the car’s currency"}, kilometers, and liters.`;
  }
  const ledgerMismatch = /^Валюта файла не совпадает с валютой автомобиля\. Требуется (amount_[a-z]{3})\.$/u.exec(message);
  if (ledgerMismatch) return `The file currency does not match the car's ledger currency. Use the ${ledgerMismatch[1]} column.`;
  return message.startsWith("Unsupported currency: ") || !hasCyrillic(message)
    ? message
    : "Check the column headers against the sample spreadsheet.";
}
