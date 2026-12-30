import { expenseAmount, expenseSave, expect, getActiveCar, openAnalytics, openJournal, openQuickActions, openTools, test } from "./garage.ts";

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
    if (request.method() === "GET") {
      const { pathname, searchParams } = new URL(request.url());
      // Auto also queries unfiltered history; the month-scoped journal must still be lazy.
      if (pathname !== path + "/expenses" || searchParams.has("month")) reads.push(pathname);
    }
  });
  await page.goto("/");
  await openTools(page, "overview");
  const recent = page.getByRole("region", { name: "Последние операции" });
  await expect(recent.getByRole("button", { name: /Парковка №/ })).toHaveCount(3);
  await expect(recent).toContainText("Парковка №7");
  await expect(page.getByRole("button", { name: /История автомобиля/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Вид автомобиля", exact: true })).toHaveAttribute("aria-expanded", "false");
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
    await (await openQuickActions(page)).getByRole("button", { name: "Мойка" }).click();
    const dialog = page.getByRole("dialog", { name: "Новый расход" });
    await expenseAmount(page).fill("850");
    await expenseSave(page).click();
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
  const journal = page.getByRole("main");
  try {
    await openJournal(page);
    await expect(journal.getByRole("button", { name: /Мойка/ })).toContainText(/850\s₽/);
    await expect(journal.getByRole("button", { name: /Парковка №/ })).toHaveCount(4);
  } finally {
    releaseMonth();
  }
  await openTools(page, "overview");
  await expect(page.getByRole("button", { name: /История автомобиля/ })).toBeVisible();
  await openJournal(page);
  await expect(journal.getByRole("button", { name: /Парковка №/ })).toHaveCount(7);
  await expect(journal.getByRole("button", { name: /Мойка/ })).toHaveCount(1);
  await openAnalytics(page);
  await expect(page.getByRole("heading", { name: "Цены в объявлениях" })).toBeVisible();
  await expect.poll(() => reads).toContain(`${path}/market`);
  await openJournal(page);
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
  await openTools(page, "overview");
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
  const data = { date: "2026-06-08", category: "fuel", amountKopecks: 245000, odometerKm: 81200, liters: 40 };
  await expect(await page.request.post(path + "/expenses", { data })).toBeOK();
  await page.goto("/");
  await openTools(page, "overview");
  const recent = page.getByRole("region", { name: "Последние операции" });
  await expect(recent).toContainText(/2\s450/);
  await expect(await page.request.post(path + "/expenses", {
    data: { ...data, odometerKm: 81840, amountKopecks: 267700 },
  })).toBeOK();
  const car = page.waitForResponse((res) => new URL(res.url()).pathname === path);
  await page.evaluate(() => window.dispatchEvent(new Event("tg-activated")));
  await expect(recent).toContainText(/2\s677/);
  expect((await (await car).json()).odometerKm).toBe(81840);
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await expect(page.getByRole("button", { name: /Пробег.*81\s840/ })).toBeVisible();
});

test("на узком экране парковка, поездка и срочные дела остаются доступны при сбое расходов", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 718661000;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await expect(await page.request.post(`${path}/odometer`, {
    data: { odometerKm: 64200, recordedDate: "2024-03-01" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/maintenance`, {
    data: { title: "Просроченное ТО", kind: "service", dueDate: "2025-02-05" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/issues`, {
    data: { title: "Проверить тормоза", severity: "high" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/trips`, {
    headers: { "Idempotency-Key": "coast-trip" },
    data: { name: "Побережье", odometerKm: 64200 },
  })).toBeOK();
  const started = await page.request.post(`${path}/parking`, {
    data: { durationMinutes: 30, spotNote: "Рядом с въездом" },
  });
  await expect(started).toBeOK();
  const parking = await started.json();
  await page.clock.setFixedTime(new Date(Date.parse(parking.expiresAt) + 1_000));
  let summaryUnavailable = true;
  await page.route(`**${path}/summary?*`, route => summaryUnavailable ? route.fulfill({
    status: 500, json: { error: { code: "internal", message: "Не удалось загрузить сводку" } },
  }) : route.continue());

  await page.goto("/");
  const road = page.getByRole("region", { name: "Сейчас", exact: true });
  await expect(road.getByRole("button", { name: /Рядом с въездом/ })).toContainText("Время вышло");
  await expect(road.getByRole("button", { name: /Побережье/ })).toBeVisible();
  await expect(page.getByText("Не удалось загрузить сводку расходов", { exact: true })).toBeVisible();

  await openQuickActions(page);
  const activeParking = road.getByRole("button", { name: /Парковка/ });
  const trip = road.getByRole("button", { name: /Побережье/ });
  const tasks = page.getByRole("region", { name: "Ближайшие дела" });
  await expect(activeParking).toContainText("Таймер истёк");
  await expect(trip).toBeVisible();
  await expect(tasks.getByRole("button").first()).toContainText("Проверить тормоза");
  await expect(tasks.getByRole("button", { name: /Просроченное ТО/ })).toContainText("Просрочено");
  await expect(page.getByRole("button", { name: /64\s200.*Обновить пробег/ })).toBeVisible();
  const monthly = page.getByRole("region", { name: "Расходы", exact: true });
  await expect(monthly.getByRole("button", { name: "Повторить" })).toBeVisible();
  await expect(monthly.getByRole("button", { name: /Расходы за месяц/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.getByRole("radio", { name: "Сначала расходы" }).check();
  await expect(page.getByRole("main").getByRole("heading", { name: /^(Ближайшие дела|Расходы)$/ })).toHaveText(["Ближайшие дела", "Расходы"]);
  await activeParking.click();
  const dialog = page.getByRole("dialog", { name: "Парковка", exact: true });
  await dialog.locator("details.parking-sheet > summary").click();
  await dialog.getByRole("button", { name: "Завершить и указать расход позже" }).click();
  await expect(dialog.getByText("Парковка завершена — записать в расходы?")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", { name: /^Расход за парковку/ })).toBeVisible();
  await expect(page.locator(".app-canvas")).toHaveJSProperty("inert", true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".app-canvas")).toHaveJSProperty("inert", false);
  await expect(activeParking).toHaveCount(0);
  await expect(trip).toBeVisible();
  await expect(tasks.getByRole("button", { name: /Просроченное ТО/ })).toBeVisible();
  summaryUnavailable = false;
  await monthly.getByRole("button", { name: "Повторить" }).click();
  await expect(monthly).toContainText("За этот месяц записей нет");
  await expect(trip).toBeVisible();
});

test("сравнение показывает полный прошлый месяц, пустой месяц не сбрасывает историю", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 718662000;
  await page.clock.setFixedTime(new Date("2026-11-16T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  for (const data of [
    { date: "2026-10-30", category: "wash", amountKopecks: 105000 },
    { date: "2026-11-15", category: "wash", amountKopecks: 60000 },
  ]) await expect(await page.request.post(`${path}/expenses`, { data })).toBeOK();

  await page.goto("/");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  const history = page.getByRole("group", { name: "Расходы за семь месяцев" });
  await expect(history.getByRole("button", { name: /окт 2026: 1\s050\s₽/i })).toBeVisible();
  await expect(history.getByRole("button", { name: /ноя 2026: 600\s₽/i })).toBeVisible();
  await openTools(page, "overview");
  const monthly = page.getByRole("region", { name: "Расходы", exact: true });
  await expect(monthly.getByRole("button", { name: /Расходы за месяц/ })).toContainText(/600\s₽/);
  await expect(monthly).toContainText(/Октябрь 2026 \(полный месяц\): 1\s050\s₽/);
  await openQuickActions(page);
  await page.getByRole("radio", { name: "Сначала расходы" }).check();
  const headings = page.getByRole("main").getByRole("heading", { name: /^(Ближайшие дела|Расходы)$/ });
  await expect(headings).toHaveText(["Расходы", "Ближайшие дела"]);
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  await page.reload();
  await openTools(page, "overview");
  await expect(monthly).toContainText("За этот месяц записей нет");
  await expect(headings).toHaveText(["Расходы", "Ближайшие дела"]);
  await expect(page.getByRole("region", { name: "Давайте настроим ваш автомобиль" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /История автомобиля/ })).toBeVisible();
  await monthly.getByRole("button", { name: "Все операции" }).click();
  await expect(page.getByRole("heading", { name: "Операции", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(page.getByText("Декабрь 2026", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText("В этом месяце пока нет расходов", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  const period = page.getByRole("combobox", { name: "Период" });
  await expect(period).toHaveValue("2026-12");
  await period.selectOption("2026-10");
  await expect(page.getByRole("region", { name: "Список операций" }).getByRole("button", { name: /Мойка/ })).toContainText(/1\s050\s₽/);
});
