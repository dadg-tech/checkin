import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, expenseAmount, expenseSave, getActiveCar, isMobileGarage, openCompactMore, openExpense, test } from "./garage.ts";

async function openGarage(page: Page, account: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  return path;
}

test("назад в Telegram сохраняет черновик, повтор расхода создаёт другую запись за сегодня", { tag: "@smoke" }, async ({ page }, info) => {
  await page.addInitScript(() => {
    const feedback = (value: string) => { document.body.dataset.feedback = value; };
    window.Telegram = { WebApp: {
      initData: "", version: "8.0", platform: "ios", ready() {}, expand() {},
      isVersionAtLeast: () => true,
      HapticFeedback: { selectionChanged: () => feedback("selection"), notificationOccurred: feedback },
      BackButton: {
        show() {}, hide() {},
        onClick: (fn) => window.addEventListener("tg-back", fn),
        offClick: (fn) => window.removeEventListener("tg-back", fn),
      },
    } };
  });
  const path = await openGarage(page, 742301000);
  const form = await openExpense(page);
  const save = expenseSave(page);
  const amount = expenseAmount(page);
  const note = form.getByLabel("Комментарий", { exact: true });
  const mileage = form.getByLabel("Пробег, км");
  const reduced = info.project.use.reducedMotion === "reduce";
  await form.getByRole("button", { name: "Мойка" }).click();
  expect(await page.locator("body").getAttribute("data-feedback")).toBe(reduced ? null : "selection");
  await amount.fill("855,75");
  await form.getByLabel("Дата расхода").fill("2026-12-11");
  await openCompactMore(page);
  await note.fill("Мойка кузова");
  await mileage.fill("42500");
  await page.evaluate(() => window.dispatchEvent(new Event("tg-back")));
  await expect(form).toBeHidden();
  await openExpense(page);
  await expect(form.getByRole("button", { name: /Вернуть черновик/ })).toBeVisible();
  await form.getByRole("button", { name: /Вернуть черновик/ }).click();
  await openCompactMore(page);
  await expect(amount).toHaveValue("855,75");
  await expect(mileage).toHaveValue("42500");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  await save.click();
  await page.getByRole("button", { name: "Изменить", exact: true }).click();
  expect(await page.locator("body").getAttribute("data-feedback")).toBe(reduced ? null : "success");
  await page.getByRole("dialog", { name: "Изменить расход" }).getByText("Действия с расходом", { exact: true }).click();
  await page.getByRole("button", { name: "Повторить расход" }).click();
  await openCompactMore(page);
  await expect(amount).toHaveValue("855.75");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-12");
  await expect(mileage).toHaveValue("");
  await expect(note).toHaveValue("Мойка кузова");
  await save.click();
  await expect(form).toBeHidden();
  const records = await page.request.get(`${path}/expenses?month=2026-12`);
  expect((await records.json()).items).toMatchObject([
    { category: "wash", amountKopecks: 85575, odometerKm: null, date: "2026-12-12" },
    { category: "wash", amountKopecks: 85575, odometerKm: 42500, date: "2026-12-11" },
  ]);
  await openExpense(page);
  await expect(form.getByRole("button", { name: /Вернуть черновик/ })).toHaveCount(0);
});

test("после потери ответа повторяется только загрузка чека, без дублей", async ({ page }) => {
  const path = await openGarage(page, 742304000);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  // Keep multipart file bytes in the browser and drop only the server's reply.
  await page.evaluate((endpoint) => {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (options?.method === "POST" && new URL(response.url).pathname === endpoint && response.status === 201) {
        window.fetch = original;
        throw new TypeError("Connection reset");
      }
      return response;
    };
  }, `${path}/attachments`);
  await openExpense(page);
  await openCompactMore(page);
  await page.getByLabel("Выбрать файл", { exact: true }).setInputFiles(
    fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url)),
  );
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await expect(form.getByText("Сумма из чека", { exact: true })).toBeVisible();
  await expenseSave(page).click();
  await expect(form).toBeHidden();
  const toast = page.locator(".toast-pill");
  await expect(toast).toContainText("Чек не прикрепился");
  await toast.getByRole("button", { name: "Повторить" }).click();
  await expect(toast.getByRole("button", { name: "Изменить" })).toBeVisible();
  expect(posts.filter((url) => url === `${path}/expenses`)).toHaveLength(1);
  expect(posts.filter((url) => url === `${path}/attachments`)).toHaveLength(2);
  const records = await page.request.get(`${path}/expenses?month=2026-12`);
  expect((await records.json()).items).toMatchObject([{ amountKopecks: 123456, attachmentCount: 1 }]);

  await toast.getByRole("button", { name: "Изменить" }).click();
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  await openCompactMore(page);
  const attachment = edit.getByRole("button", { name: /Открыть qr_receipt/ });
  await attachment.press("Enter");
  const close = page.getByRole("dialog", { name: /qr_receipt/ }).getByRole("button", { name: "Закрыть" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("dialog", { name: /qr_receipt/ }).getByRole("link", { name: "Скачать оригинал" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(attachment).toBeFocused();
  await expect(edit).toBeVisible();
});

test("операции сохраняют поиск, фильтры и позицию при навигации", async ({ page }) => {
  const path = await openGarage(page, 742307000);
  for (let i = 0; i < 20; i++) {
    await expect(await page.request.post(`${path}/expenses`, {
      data: { category: "wash", date: "2026-12-11", amountKopecks: 80000, comment: `Бокс ${i}` },
    })).toBeOK();
  }
  const expenses = page.getByRole("tab", { name: "Расходы" });
  const overview = page.getByRole("tab", { name: "Авто" });
  const main = page.getByRole("main");
  async function openOperations() {
    await expenses.click();
    await page.getByRole("button", { name: "Журнал операций" }).click();
  }
  await openOperations();
  await page.getByRole("button", { name: "Мойка", exact: true }).click();
  const search = page.getByRole("searchbox");
  await search.fill("Бокс");
  await expect(page.getByText("20 операций", { exact: true })).toBeVisible();
  await main.evaluate((element) => { element.scrollTop = 340; });
  await overview.click();
  await openOperations();
  await expect(search).toHaveValue("Бокс");
  await expect(page.getByRole("button", { name: "Мойка", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(340);
  await expenses.click();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page.getByRole("heading", { name: "Расходы", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await expect(search).toHaveValue("Бокс");
  await expect(page.getByRole("button", { name: "Мойка", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("встроенная клавиатура редактирует сумму, объём и цену заправки", async ({ page }) => {
  const path = await openGarage(page, 742309000);
  const form = await openExpense(page);
  const amount = expenseAmount(page);
  const liters = form.getByLabel("Объём, л", { exact: true });
  const price = form.getByLabel("Цена, ₽/л");
  const keypad = form.getByRole("group", { name: "Цифровая клавиатура" });
  const key = (name: string) => keypad.getByRole("button", { name, exact: true });
  await expect(amount).toBeFocused();
  for (const digit of ["2", "0", "0", "Десятичный разделитель", "5", "0", "Стереть цифру"]) await key(digit).click();
  await expect(amount).toHaveValue("200,5");
  await expect(amount).toBeFocused();
  await liters.click();
  await key("4").click();
  await expect(liters).toHaveValue("4");
  await expect(price).toHaveValue("50.13");

  await price.selectText();
  await key("6").click();
  await key("0").click();
  await expect(amount).toHaveValue("240");
  await openCompactMore(page);
  await form.getByRole("button", { name: "Клавиатура устройства", exact: true }).click();
  await expect(price).toBeFocused();
  await expect(keypad).toHaveCount(0);
  await price.press("End");
  await price.press("Backspace");
  await price.press("1");
  await expect(amount).toHaveValue("244");

  const response = page.waitForResponse((entry) => entry.url().endsWith(`${path}/expenses`) && entry.request().method() === "POST");
  await expenseSave(page).click();
  expect(await (await response).json()).toMatchObject({ amountKopecks: 24400, liters: 4 });
});

test("шаблон из формы подставляет поля, но не создаёт расход до подтверждения", async ({ page }) => {
  const path = await openGarage(page, 742310000);
  const template = await page.request.post(`${path}/templates`, { data: {
    name: "Парковка у дома", category: "parking", amountKopecks: 14500, comment: "Северный въезд",
  } });
  await expect(template).toBeOK();
  const { id: templateId } = await template.json();
  await page.reload();
  if (!(await isMobileGarage(page))) {
    await expect(page.getByRole("tablist", { name: "Разделы гаража" })).toHaveAttribute("aria-orientation", "vertical");
  }
  const form = await openExpense(page);
  const categories = form.getByRole("group", { name: "Категория", exact: true });
  const amount = expenseAmount(page);
  await form.getByLabel("Дата расхода").fill("2026-12-11");
  await form.getByRole("button", { name: "Шаблоны", exact: true }).click();
  await form.getByRole("region", { name: "Мои шаблоны", exact: true }).getByRole("button", { name: /^Парковка у дома/ }).click();
  await expect(amount).toHaveValue("145");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  const parking = categories.getByRole("button", { name: "Парковка", exact: true });
  await expect(parking).toHaveAttribute("aria-pressed", "true");
  await expect(parking).toBeInViewport();
  expect(await categories.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await openCompactMore(page);
  const comment = form.getByLabel("Комментарий", { exact: true });
  await expect(comment).toBeVisible();
  await expect(comment).toHaveValue("Северный въезд");
  expect(await form.locator(".panel-body").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect((await (await page.request.get(`${path}/expenses?month=2026-12`)).json()).items).toEqual([]);

  const response = page.waitForResponse((entry) => entry.url().endsWith(`${path}/expenses`) && entry.request().method() === "POST");
  await amount.fill("146");
  await expenseSave(page).click();
  const saved = await response;
  expect(saved.request().postDataJSON()).toMatchObject({ amountKopecks: 14600, templateId });
  expect(await saved.json()).toMatchObject({ category: "parking", amountKopecks: 14600, comment: "Северный въезд" });
});
