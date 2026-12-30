import { execFileSync } from "node:child_process";
import test from "node:test";
import { loadCatalog } from "./i18n.ts";

test("API validation messages follow the browser language and retain the original response", async () => {
  const en = await loadCatalog("en");
  const cases = [
    [403, "reauth_required", "Войдите заново с помощью ключа.", en["api.freshLoginRequired"]],
    [400, "validation_error", "Укажите дату в формате ГГГГ-ММ-ДД.", "Enter a date in YYYY-MM-DD format."],
    [422, "validation_error", "Максимальная длина — 500 символов.", "Use no more than 500 characters."],
    [422, "validation_error", "Укажите целое число от 0 до 120.", "Enter a whole number from 0 to 120."],
    [400, "validation_error", "Пробег должен быть больше 12\u202f345 км.", "The odometer reading must be greater than 12,345 km."],
    [400, "invalid_csv", "Строка 14 не прочиталась. Проверьте кавычки и разделители в этой строке.", "Could not read row 14. Check its quotes and delimiters."],
    [409, "csv_changed", "Файл или журнал изменились с момента проверки. Проверьте таблицу ещё раз.", "The file or journal changed after the review. Review the spreadsheet again."],
    [422, "new_validation_error", "Неизвестная проверка.", en["api.checkTheFieldsYouFilledInAndTry"]],
    [400, "invalid_csv", "Unsupported currency: amount_Другое", "Unsupported currency: amount_Другое"],
    [400, "validation_error", "Choose a category.", "Choose a category."],
  ] as const;

  // Browser language is read at import time, so load the API in a fresh process
  // per language to avoid changing the language of the other tests.
  for (const lang of ["en", "ru"]) {
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => ${JSON.stringify(lang)} } });
      const { ApiError, createCarApi, getErrorMessage } = await import("./api.ts");

      for (const [status, code, original, english] of ${JSON.stringify(cases)}) {
        const error = new ApiError(status, code, original, "field");
        assert.equal(getErrorMessage(error), ${JSON.stringify(lang)} === "en" ? english : original);
        assert.equal(error.message, original);
      }

      const rows = [
        { row: 7, field: "Сумма", message: "Не указана сумма. Введите число больше нуля." },
        { row: 12, field: "Описание", message: "Сократите комментарий до 500 символов." },
      ];
      const original = "Найдено ошибок: 2. Первая (строка 7): " + rows[0].message;
      globalThis.fetch = async () => Response.json({
        error: { code: "csv_import_error", message: original, field: "file" },
        rowErrors: rows,
      }, { status: 400 });
      const file = new File(["date,category,amount_rub"], "expenses.csv");
      await assert.rejects(createCarApi(7).previewExpensesCsv(file, new AbortController().signal), (error) => {
        assert.ok(error instanceof ApiError);
        assert.equal(getErrorMessage(error), ${JSON.stringify(lang)} === "en"
          ? "2 errors found. First error (row 7): The amount is missing. Enter a number greater than zero."
          : original);
        assert.equal(error.message, original);
        assert.deepEqual(error.rowErrors, rows);
        return true;
      });

      const single = new ApiError(400, "csv_import_error", rows[0].message, "file", rows.slice(0, 1));
      assert.equal(getErrorMessage(single), ${JSON.stringify(lang)} === "en"
        ? "Error in row 7: The amount is missing. Enter a number greater than zero."
        : rows[0].message);
    `], { cwd: new URL(".", import.meta.url) });
  }
});
