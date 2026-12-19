import type { Page, Route } from "@playwright/test";
import { expect, getActiveCar, test } from "./garage.ts";

async function openGarage(page: Page, account: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  const add = page.getByRole("button", { name: "Добавить расход", exact: true });
  const form = page.getByRole("dialog", { name: "Новый расход" });
  const resume = form.getByRole("button", { name: /Вернуть черновик/ });
  await expect(add).toBeEnabled();
  async function restore() {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await add.click();
    await resume.click();
  }
  async function records() {
    const response = await page.request.get(`${path}/expenses?month=2026-12`);
    await expect(response).toBeOK();
    return (await response.json()).items;
  }
  return { path, add, form, resume, restore, records };
}

test("после потери ответа простая запись уходит в очередь и повторяется с тем же ключом", async ({ page }) => {
  const { path, add, form, resume, records } = await openGarage(page, 742310000);
  const endpoint = `${path}/expenses`;
  const keys: string[] = [];
  const statuses: number[] = [];
  await page.route(endpoint, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    keys.push(request.headers()["idempotency-key"] ?? "");
    if (keys.length > 1) {
      const response = await route.fetch();
      statuses.push(response.status());
      return route.fulfill({ response });
    }
    const committed = await route.fetch();
    expect(committed.status()).toBe(201);
    await route.abort("connectionreset");
  });
  await add.click();
  const amount = form.getByLabel(/Сумма в рублях/);
  await amount.fill("790,25");
  await form.getByRole("button", { name: "Мойка" }).click();
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");
  await page.locator(".offline-banner").getByRole("button", { name: "Очередь" }).click();
  const queue = page.getByRole("dialog", { name: "Очередь отправки" });
  const sendNow = queue.getByRole("button", { name: "Отправить сейчас" });
  if (await sendNow.isVisible().catch(() => false)) await sendNow.click();
  await expect.poll(() => keys.length).toBe(2);
  await expect.poll(() => statuses.length).toBe(1);
  expect(statuses).toEqual([200]);
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
  await expect.poll(records).toMatchObject([{ amountKopecks: 79025, category: "wash" }]);
  await queue.getByRole("button", { name: "Закрыть" }).click();
  await expect(queue).toBeHidden();
  await add.click();
  await expect(resume).toHaveCount(0);
});

test("Escape сохраняет правки позиций, остаток и файл разобранного чека", async ({ page }) => {
  const { restore, records } = await openGarage(page, 742313000);
  await page.route("**/receipts/recognize", (route) => route.fulfill({ json: {
    amountKopecks: 90000, date: "2026-12-10", items: [
      { name: "Услуга", category: "other", amountKopecks: 75000 },
      { name: "Кофе", category: "other", amountKopecks: 15000 },
    ],
  } }));
  await page.getByLabel("Чек", { exact: true }).setInputFiles("public/icons/icon-192.png");
  const review = page.getByRole("dialog", { name: "Разбор чека" });
  await review.getByLabel("Учесть Кофе").uncheck();
  await review.getByLabel("Название позиции 1").fill("Мойка кузова");
  await review.getByLabel("Категория, Мойка кузова").selectOption("wash");
  await review.getByLabel("Сумма в рублях, Мойка кузова").fill("749,50");
  await review.getByLabel("Дата расхода").fill("2026-12-11");
  const remainder = review.getByLabel(/Не учитывать остаток 0,50/);
  await remainder.check();
  await restore();
  await expect(review.getByLabel("Учесть Кофе")).not.toBeChecked();
  await expect(review.getByLabel("Сумма в рублях, Мойка кузова")).toHaveValue("749,50");
  await expect(remainder).toBeChecked();
  expect(await records()).toHaveLength(0);
  await review.getByRole("button", { name: "Сохранить" }).click();
  await expect(review).toBeHidden();
  await expect.poll(records).toMatchObject([{
    amountKopecks: 74950, category: "wash", comment: "Мойка кузова", date: "2026-12-11", attachmentCount: 1,
  }]);
});

test("прерванная проверка QR не блокирует восстановленный черновик и повторное сканирование", async ({ page }) => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: {
      initData: "", version: "8.0", platform: "ios", ready() {}, expand() {},
      isVersionAtLeast: () => true,
      showScanQrPopup(_params, callback) {
        callback("t=20261211T2345&s=1233.45&fn=1234567890123456&i=42&fp=1234567890&n=1");
      },
    } };
  });
  const { add, form, restore, records } = await openGarage(page, 742316000);
  let hold!: (route: Route) => void;
  const pending = new Promise<Route>((resolve) => { hold = resolve; });
  await page.route("**/receipts/parse-qr", hold, { times: 1 });
  await add.click();
  const amount = form.getByLabel(/Сумма в рублях/);
  const scan = form.getByRole("button", { name: "Сканировать QR чека" });
  const save = form.getByRole("button", { name: "Сохранить", exact: true });
  await amount.fill("89");
  await scan.click();
  const firstScan = await pending;
  await expect(save).toBeDisabled();
  await restore();
  await firstScan.abort();
  await expect(amount).toHaveValue("89");
  await expect(save).toBeEnabled();
  await scan.click();
  await expect(amount).toHaveValue("1233.45");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  expect(await records()).toHaveLength(0);
});

test("повторная проверка PDF из черновика ждёт явного подтверждения перед отправкой", async ({ page }) => {
  const { restore, form } = await openGarage(page, 742319000);
  let uploads = 0;
  await page.route("**/receipts/recognize", (route) => {
    uploads++;
    return route.fulfill({ json: { date: "2026-12-11", amountKopecks: 12345 } });
  });
  await page.getByLabel("Чек", { exact: true }).setInputFiles({
    name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.5\n%%EOF"),
  });
  const confirm = form.getByRole("button", { name: "Отправить чек" });
  await expect(confirm).toBeVisible();
  await restore();
  await expect(confirm).toBeVisible();
  expect(uploads).toBe(0);
  await confirm.click();
  await expect(form.getByLabel(/Сумма в рублях/)).toHaveValue("123.45");
  expect(uploads).toBe(1);
});

test("две покупки и итог видны сразу после сохранения, даже если обновление сводки задержалось", async ({ page }) => {
  const { path, records } = await openGarage(page, 742322000);
  await expect(page.getByRole("button", { name: /Расходы за месяц/ })).toContainText(/0\s₽/);
  await page.route("**/receipts/recognize", (route) => route.fulfill({ json: {
    amountKopecks: 90000, date: "2026-12-10", items: [
      { name: "Мойка", category: "wash", amountKopecks: 75000 },
      { name: "Омывайка", category: "other", amountKopecks: 15000 },
    ],
  } }));
  await page.getByLabel("Чек", { exact: true }).setInputFiles("public/icons/icon-192.png");
  const review = page.getByRole("dialog", { name: "Разбор чека" });
  await expect(review).toBeVisible();
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${path}/summary?*`, async (route) => {
    await hold;
    await route.continue();
  });
  try {
    await review.getByRole("button", { name: "Сохранить" }).click();
    await expect(review).toBeHidden();
    const recent = page.getByRole("region", { name: "Последние операции" });
    await expect(recent).toContainText("Омывайка");
    await expect(recent).toContainText("Мойка");
    await expect(page.getByRole("button", { name: /Расходы за месяц/ })).toContainText(/900\s₽/);
    await expect.poll(records).toMatchObject([{ amountKopecks: 15000 }, { amountKopecks: 75000, attachmentCount: 1 }]);
  } finally {
    release();
  }
});
