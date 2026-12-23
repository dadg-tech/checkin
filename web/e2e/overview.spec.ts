import { expect, getActiveCar, test } from "./garage.ts";

test("обзор получает только три последних операций и показывает запись до повторной загрузки", { tag: "@smoke" }, async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 718657000 + page.viewportSize()!.width;
  const date = "2026-11-16";
  await page.clock.setFixedTime(new Date(`${date}T12:00:00Z`));
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  for (let i = 1; i <= 7; i++) {
    await expect(await page.request.post(`${path}/expenses`, {
      data: { date, category: "parking", amountKopecks: 1000, comment: `Парковка №${i}` },
    })).toBeOK();
  }

  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET") reads.push(new URL(request.url()).pathname);
  });
  await page.goto("/");
  const recent = page.getByRole("region", { name: "Последние операции" });
  await expect(recent.getByRole("button", { name: /Парковка №/ })).toHaveCount(3);
  await expect(recent).toContainText("Парковка №7");
  await expect(page.getByRole("button", { name: /ТО и состояние машины/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /История автомобиля/ })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Вид автомобиля" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Индекс здоровья" })).toHaveCount(0);
  await expect(recent).not.toContainText("Парковка №2");
  expect(reads).not.toContain(`${path}/expenses`);
  expect(reads).not.toContain(`${path}/tires`);
  expect(reads).not.toContain(`${path}/market`);

  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${path}/summary?*`, async (route) => {
    await hold;
    await route.continue();
  }, { times: 1 });
  try {
    await page.getByRole("group", { name: "Быстрые действия" }).getByRole("button", { name: "Мойка" }).click();
    const dialog = page.getByRole("dialog", { name: "Новый расход" });
    await dialog.getByLabel(/Сумма в рублях/).fill("850");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(recent.getByRole("button", { name: /Мойка/ })).toContainText(/850\s₽/);
    await expect(recent.getByRole("button", { name: /Парковка №/ })).toHaveCount(2);
    await expect(page.getByRole("button", { name: /Расходы за месяц/ })).toContainText(/920\s₽/);
    expect(reads).not.toContain(`${path}/expenses`);
  } finally {
    release();
  }

  await expect(page.getByRole("heading", { name: "Цены в объявлениях" })).toHaveCount(0);
  let releaseMonth!: () => void;
  const month = new Promise<void>(resolve => { releaseMonth = resolve; });
  await page.route(`**${path}/expenses?*`, async route => {
    await month;
    await route.continue();
  }, { times: 1 });
  const journal = page.locator(".journal-main");
  try {
    await page.getByRole("tab", { name: "Расходы", exact: true }).click();
    await expect(journal.getByRole("button", { name: /Мойка/ })).toContainText(/850\s₽/);
    await expect(journal.getByRole("button", { name: /Парковка №/ })).toHaveCount(4);
  } finally {
    releaseMonth();
  }
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await expect(page.getByRole("button", { name: /История автомобиля/ })).toBeVisible();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(journal.getByRole("button", { name: /Парковка №/ })).toHaveCount(7);
  await expect(journal.getByRole("button", { name: /Мойка/ })).toHaveCount(1);
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Цены в объявлениях" })).toBeVisible();
  await expect.poll(() => reads).toContain(`${path}/market`);
  await page.getByRole("button", { name: "Операции", exact: true }).click();
  await expect(page.getByRole("button", { name: /Парковка №/ })).toHaveCount(7);
  expect(reads).toContain(`${path}/expenses`);
});

test("обзор показывает последние операции, если сервер ещё возвращает старую сводку", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 718660000 + page.viewportSize()!.width;
  const date = "2026-11-16";
  await page.clock.setFixedTime(new Date(`${date}T12:00:00Z`));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/expenses`, {
    data: { date, category: "wash", amountKopecks: 75100, comment: "На набережной" },
  })).toBeOK();
  await page.route(`**${path}/summary?*`, async (route) => {
    const response = await route.fetch();
    const legacy = await response.json();
    delete legacy.recentExpenses;
    await route.fulfill({ response, json: legacy });
  });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Последние операции" })).toContainText("На набережной");
});

test("при возврате из чата свежие расходы и пробег появляются без перезагрузки", async ({ page }) => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: {
      initData: "", platform: "ios", version: "8.0", ready() {}, expand() {},
      onEvent(name, listener) { window.addEventListener("tg-" + name, listener); },
      offEvent(name, listener) { window.removeEventListener("tg-" + name, listener); },
    } };
  });
  const telegramId = 548700000 + page.viewportSize()!.width;
  await page.clock.setFixedTime(new Date("2026-06-08T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const data = { date: "2026-06-08", category: "fuel", amountKopecks: 245000, odometerKm: 81200 };
  await expect(await page.request.post(path + "/expenses", { data })).toBeOK();
  await page.goto("/");
  const recent = page.getByRole("region", { name: "Последние операции" });
  await expect(recent).toContainText(/2\s450/);
  await expect(await page.request.post(path + "/expenses", {
    data: { ...data, odometerKm: 81840, amountKopecks: 267700 },
  })).toBeOK();
  const car = page.waitForResponse((res) => new URL(res.url()).pathname === path);
  await page.evaluate(() => window.dispatchEvent(new Event("tg-activated")));
  await expect(recent).toContainText(/2\s677/);
  expect((await (await car).json()).odometerKm).toBe(81840);
});
