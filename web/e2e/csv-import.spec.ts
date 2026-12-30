import { readFile } from "node:fs/promises";
import type { Page, TestInfo } from "@playwright/test";
import { expect, getActiveCar, installTelegramBackButton, openProfile, test } from "./garage.ts";

const fixture = (name: string) => `../server/internal/httpapi/testdata/csv/${name}.csv`;

async function openAdvanced(page: Page) {
  await openProfile(page, "export");
}

async function openImport(page: Page) {
  await openAdvanced(page);
  await page.getByRole("button", { name: "Загрузить расходы из таблицы" }).click();
  await expect(page.getByRole("dialog", { name: "Загрузка из таблицы" })).toBeVisible();
  return page.getByRole("dialog");
}

async function setup(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.patch(path, { data: { name: "Škoda Octavia" } })).toBeOK();
  await page.goto("/");
  return { path, dialog: await openImport(page) };
}

async function capture(page: Page, _testInfo: TestInfo, _file: string) {
  const body = page.getByRole("dialog").locator(".sheet-body");
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

test("образец CSV, отмена, повторная отправка и открытие нужного месяца", async ({ page }, testInfo) => {
  const { path, dialog } = await setup(page, 908710);
  const summary = async () => (await page.request.get(path + "/summary?month=2026-03")).json();
  await expect(dialog.getByText("Škoda Octavia")).toBeVisible();
  await capture(page, testInfo, "start");
  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Скачать образец таблицы" }).click();
  const file = await download;
  const sample = { name: file.suggestedFilename(), mimeType: "text/csv", buffer: await readFile(await file.path()) };
  expect(sample.name).toBe("checkin-expenses-example.csv");
  expect(sample.buffer).toEqual(await readFile("../server/internal/httpapi/checkin-expenses-example.csv"));
  const load = () => dialog.getByLabel("Таблица с расходами").setInputFiles(sample);
  await load();
  const save = dialog.getByRole("button", { name: "Добавить 3 записи" });
  await expect(save).toBeEnabled();
  await expect(dialog.getByRole("region", { name: "Итоги проверки" })).toContainText(/3 840,50\s₽/);
  await capture(page, testInfo, "preview");
  await dialog.getByText(/Распознано колонок/).click();
  await expect(dialog.getByText("Пробег, км")).toBeVisible();
  await dialog.getByText(/Распознано колонок/).click();
  await expect(dialog.getByText(/40,25\sл.*84\s720.*км/)).toBeVisible();
  expect(await summary()).toMatchObject({ entryCount: 0 });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await summary()).toMatchObject({ entryCount: 0 });

  await openImport(page);
  await load();
  let requests = 0;
  page.on("request", (req) => { if (req.url().endsWith("/csv/confirm")) requests++; });
  // WebKit's route.fetch drops file parts. Lose only the first real response.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (...args) => {
      const response = await send(...args);
      if (response.ok && response.url.endsWith("/csv/confirm")) {
        window.fetch = send;
        throw new TypeError("Connection lost after commit");
      }
      return response;
    };
  });
  await save.click();
  await dialog.getByRole("button", { name: "Повторить подтверждение" }).click();
  await expect(dialog.getByText("Расходы добавлены")).toBeVisible();
  await expect(dialog.getByText(/Повторных записей нет/)).toBeVisible();
  expect(requests).toBe(2);
  expect(await summary()).toMatchObject({ entryCount: 3, totalKopecks: 384050, totalLiters: 40.25 });
  await dialog.getByRole("button", { name: "Открыть операции" }).click();
  await expect(page.getByRole("tab", { name: "Расходы" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "Период", exact: true })).toHaveValue("2026-03");
  await expect(page.getByRole("region", { name: "Список операций" })
    .getByRole("button", { name: /Парковка у вокзала/ })).toBeVisible();
  await openImport(page);
  await load();
  await expect(dialog.getByText("В файле нет новых расходов.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Добавить \d/ })).toHaveCount(0);
});

test("неизвестные заголовки, валюта и совпадения требуют решения", async ({ page }, testInfo) => {
  const compact = page.viewportSize()!.width < 768;
  if (compact) await installTelegramBackButton(page);
  const { path, dialog } = await setup(page, 908711);
  const load = (name: string) => dialog.getByLabel("Таблица с расходами").setInputFiles(fixture(name));
  await dialog.getByText("Для продвинутых: все колонки и формат таблицы").click();
  await expect(dialog.getByText(/один лист без формул/)).toBeVisible();
  await dialog.getByLabel("Таблица с расходами").setInputFiles({
    name: "legacy.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([0xff]),
  });
  await expect(dialog.getByRole("alert")).toContainText("«CSV UTF-8»");
  await load("empty");
  await expect(dialog.getByRole("alert")).toContainText("пустая");
  await load("unknown");
  await expect(dialog.getByRole("alert")).toContainText("Категория");
  await expect(dialog.getByText("Не распознана").first()).toBeVisible();
  await load("bom");
  const save = dialog.getByRole("button", { name: "Добавить 2 записи" });
  await expect(save).toBeDisabled();
  await expect(dialog.getByText("Объём, л")).toBeVisible();
  await capture(page, testInfo, "warnings");
  await dialog.getByRole("checkbox", { name: /Подтверждаю/ }).check();
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Ошибки · 1" }).click();
  await expect(dialog.getByText("Строка 6")).toBeVisible();
  await expect(dialog.getByText(/Неверная дата/)).toBeVisible();
  await dialog.getByRole("button", { name: "Совпадения · 1" }).click();
  await expect(dialog.getByText(/Совпали дата и сумма · строка 3/)).toBeVisible();
  await dialog.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Добавить 3 записи" })).toBeEnabled();
  if (compact) await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  else await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(dialog.getByRole("button", { name: "Добавить 3 записи" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Пропустить", exact: true }).click();
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(save).toBeEnabled();
  await capture(page, testInfo, "match");
  await save.click();
  const report = dialog.getByRole("region", { name: "Результат загрузки" });
  await expect(report).toContainText(/3 250,50\s₽/);
  await expect(report).toContainText("Пропущено дублей2");
  await expect(report).toContainText("Пропущено из-за ошибок1");
  await capture(page, testInfo, "report");
  expect(await (await page.request.get(path + "/summary?month=2026-03")).json()).toMatchObject({ entryCount: 2, totalKopecks: 325050 });
});

test("устаревший просмотр не сохраняет изменения без повторной проверки", async ({ page }) => {
  const { path, dialog } = await setup(page, 908712);
  await dialog.getByLabel("Таблица с расходами").setInputFiles(fixture("valid"));
  const save = dialog.getByRole("button", { name: "Добавить 3 записи" });
  await expect(save).toBeEnabled();
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "parking", date: "2026-03-03", amountKopecks: 25050, comment: "Парковка у вокзала" },
  })).toBeOK();
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("изменились");
  await dialog.getByRole("button", { name: "Проверить заново" }).click();
  await expect(dialog.getByRole("button", { name: "Добавить 2 записи" })).toBeEnabled();
  expect(await (await page.request.get(path + "/summary?month=2026-03")).json()).toMatchObject({ entryCount: 1 });
});

test("расходы Excel проходят предпросмотр и проверку дублей", async ({ page }) => {
  const { dialog } = await setup(page, 908775);
  await dialog.getByLabel("Таблица с расходами").setInputFiles("../server/internal/httpapi/checkin-expenses-example.csv");
  await dialog.getByRole("button", { name: "Добавить 3 записи" }).click();
  await expect(dialog.getByText("Расходы добавлены")).toBeVisible();
  await dialog.getByRole("button", { name: "Открыть операции" }).click();
  await openAdvanced(page);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать расходы в Excel" }).click();
  const book = await download;
  expect(book.suggestedFilename()).toBe("checkin-expenses.xlsx");
  await page.getByRole("button", { name: "Загрузить расходы из таблицы" }).click();
  await dialog.getByLabel("Таблица с расходами").setInputFiles({
    name: book.suggestedFilename(), mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await readFile(await book.path()),
  });
  await expect(dialog.getByText("В файле нет новых расходов.")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Итоги проверки" }).getByText("Точные дубли").locator("..")).toContainText("3");
});

test("неподходящий файл замены сохраняет проверенный CSV", async ({ page }) => {
  const { dialog } = await setup(page, 908713);
  const picker = dialog.getByLabel("Таблица с расходами");
  const totals = dialog.getByRole("region", { name: "Итоги проверки" });
  const save = dialog.getByRole("button", { name: "Добавить 3 записи" });
  await picker.setInputFiles("../server/internal/httpapi/checkin-expenses-example.csv");
  await expect(save).toBeEnabled();
  await expect(totals).toContainText(/3 840,50\s₽/);
  await picker.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a spreadsheet") });
  await expect(dialog.getByRole("alert")).toContainText("Выберите файл CSV или XLSX");
  await expect(totals).toContainText(/3 840,50\s₽/);
  await expect(save).toBeEnabled();
  await picker.setInputFiles({ name: "large.csv", mimeType: "text/csv", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) });
  await expect(dialog.getByRole("alert")).toContainText("Файл больше 5 МБ");
  await expect(totals).toContainText(/3 840,50\s₽/);
  await expect(save).toBeEnabled();
  await picker.setInputFiles({ name: "legacy.csv", mimeType: "text/csv", buffer: Buffer.from([0xff]) });
  await expect(dialog.getByRole("alert")).toContainText("«CSV UTF-8»");
  await expect(totals).toContainText(/3 840,50\s₽/);
  await expect(save).toBeEnabled();
});
