import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, getActiveCar, test } from "./garage.ts";

async function openGarage(page: Page, account: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Карточка автомобиля" })).toBeVisible();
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
  const add = page.getByRole("button", { name: "Добавить расход", exact: true });
  const form = page.getByRole("dialog", { name: "Новый расход" });
  const save = form.getByRole("button", { name: "Сохранить", exact: true });
  const reduced = info.project.use.reducedMotion === "reduce";
  await add.click();
  await form.getByRole("button", { name: "Мойка" }).click();
  expect(await page.locator("body").getAttribute("data-feedback")).toBe(reduced ? null : "selection");
  await form.getByLabel(/Сумма в рублях/).fill("855,75");
  await form.getByRole("button", { name: "Вчера" }).click();
  await form.getByText("Пробег и заметка").click();
  await form.getByLabel("Заметка").fill("Мойка кузова");
  await form.getByLabel("Пробег, км").fill("42500");
  await page.evaluate(() => window.dispatchEvent(new Event("tg-back")));
  await expect(form).toBeHidden();
  await add.click();
  await expect(form.getByRole("button", { name: /Вернуть черновик/ })).toBeVisible();
  await form.getByRole("button", { name: /Вернуть черновик/ }).click();
  await expect(form.getByLabel(/Сумма в рублях/)).toHaveValue("855,75");
  await expect(form.getByLabel("Пробег, км")).toHaveValue("42500");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  await save.click();
  await page.getByRole("button", { name: "Изменить", exact: true }).click();
  expect(await page.locator("body").getAttribute("data-feedback")).toBe(reduced ? null : "success");
  await page.getByRole("button", { name: "Повторить расход" }).click();
  await expect(form.getByLabel(/Сумма в рублях/)).toHaveValue("855.75");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-12");
  await expect(form.getByLabel("Пробег, км")).toHaveValue("");
  await expect(form.getByLabel("Заметка")).toHaveValue("Мойка кузова");
  await save.click();
  await expect(form).toBeHidden();
  const records = await page.request.get(`${path}/expenses?month=2026-12`);
  expect((await records.json()).items).toMatchObject([
    { category: "wash", amountKopecks: 85575, odometerKm: null, date: "2026-12-12" },
    { category: "wash", amountKopecks: 85575, odometerKm: 42500, date: "2026-12-11" },
  ]);
  await add.click();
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
  await page.getByLabel("Чек", { exact: true }).setInputFiles(
    fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url)),
  );
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await expect(form.getByRole("img", { name: "Сумма из чека" })).toBeVisible();
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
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
  const edit = page.getByRole("dialog", { name: "Редактировать запись" });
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
  const overview = page.getByRole("tab", { name: "Главная" });
  const main = page.getByRole("main");
  await expenses.click();
  await page.getByRole("button", { name: "Мойка", exact: true }).click();
  const search = page.getByRole("searchbox");
  await search.fill("Бокс");
  await expect(page.getByText(/Найдено: расходов 20/)).toBeVisible();
  await main.evaluate((element) => { element.scrollTop = 340; });
  await overview.click();
  await expenses.click();
  await expect(search).toHaveValue("Бокс");
  await expect(page.getByRole("button", { name: "Мойка", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(340);
  await expenses.click();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0);
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  await expect(page.getByRole("region", { name: "Итог за месяц" })).toBeVisible();
  await page.getByRole("button", { name: "Операции", exact: true }).click();
  await expect(search).toHaveValue("Бокс");
  await expect(page.getByRole("button", { name: "Мойка", exact: true })).toHaveAttribute("aria-pressed", "true");
});
