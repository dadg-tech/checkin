import { expect, expenseAmount, expenseSave, getActiveCar, installTelegramBackButton, openCarTab, openJournal, test } from "./garage.ts";

test("история загружается по запросу и объединяет ремонт, платёж и пробег", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783960000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/service-logs`, { data: {
    kind: "repair", title: "Замена колодок", doneDate: "2025-02-13", amountKopecks: 840050, odometerKm: 42000,
  } })).toBeOK();
  await expect(await page.request.post(`${path}/expenses`, { data: {
    category: "wash", date: "2025-04-04", amountKopecks: 60000, comment: "Мойка кузова",
  } })).toBeOK();
  await expect(await page.request.post(`${path}/odometer`, {
    data: { odometerKm: 48000, recordedDate: "2026-03-01" },
  })).toBeOK();

  let requested = false;
  page.on("request", req => {
    if (new URL(req.url()).pathname === `${path}/history`) requested = true;
  });
  await page.goto("/");
  await openCarTab(page);
  const open = page.getByRole("button", { name: /История автомобиля/ });
  await expect(open).toBeVisible();
  expect(requested).toBe(false);
  await open.click();

  const history = page.getByRole("region", { name: "История автомобиля" });
  const year = history.getByLabel("Год истории");
  await expect(year).toHaveValue("2026");
  if (page.viewportSize()?.width === 320) {
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await history.locator(".history-heading").evaluate(header => {
      const heading = header.querySelector("#history-heading")!;
      const select = header.querySelector("select")!;
      return select.getBoundingClientRect().top >= heading.getBoundingClientRect().bottom &&
        heading.scrollWidth <= heading.clientWidth + 1;
    })).toBe(true);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  }
  await expect(history).toContainText(/48\s000\sкм/);
  await year.selectOption("2025");
  const total = history.getByRole("status");
  await expect(total).toContainText(/9\s000,50\s₽/);
  const months = history.locator(".history-months button");
  await expect(months).toHaveCount(12);
  expect(await months.evaluateAll(buttons => buttons.every(button => button.clientWidth >= 44 &&
    button.clientHeight >= 44 && (button as HTMLElement).innerText.trim().length >= 3))).toBe(true);
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await history.getByRole("button", { name: /Февраль 2025, 1 запись/ }).press("Enter");
  await expect(history.getByText("Мойка кузова")).toHaveCount(0);
  await expect(total).toContainText(/8\s400,50\s₽/);
  await history.getByRole("button", { name: "Показать весь год" }).click();
  await history.getByLabel("Тип события").selectOption("work");
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await history.getByRole("searchbox").fill("Стартер");
  await expect(history.getByText("Ничего не найдено")).toBeVisible();
  await history.getByRole("button", { name: "Очистить поиск" }).click();
  const visit = history.getByRole("button", { name: /Замена колодок/ });
  await expect(visit).toContainText(/42\s000\sкм/);
  await visit.click();
  expect(await history.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  await history.getByRole("button", { name: "Ремонт · Замена колодок", exact: true }).press("Enter");
  const work = page.getByRole("dialog", { name: "Ремонт", exact: true });
  await expect(work).toContainText("Замена колодок");
  await work.getByRole("button", { name: "Готово" }).click();
  await history.getByRole("button", { name: "Открыть расход" }).click();
  await expenseAmount(page).fill("8300");
  await expenseSave(page).click();
  await expect(total).toContainText(/8\s300\s₽/);
  await expect(history.getByRole("button", { name: "К инструментам авто" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await expect(open).toBeInViewport();
});

test("после ошибки можно повторить загрузку и вернуться в журнал кнопкой Telegram", async ({ page }) => {
  await installTelegramBackButton(page);
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783970000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const route = `**${path}/history*`;
  await page.route(route, req => req.fulfill({ status: 503 }));
  await page.goto("/?tab=journal");
  await openJournal(page);
  await page.getByRole("button", { name: "Инструменты журнала" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "История автомобиля" }).click();
  const history = page.getByRole("region", { name: "История автомобиля" });
  await expect(history.getByRole("alert")).toContainText("Не удалось загрузить историю");
  await page.unroute(route);
  await history.getByRole("button", { name: "Повторить" }).click();
  await expect(history.getByText("История пока пуста")).toBeVisible();
  await expect(history.getByRole("button", { name: "К операциям" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await expect(page.getByRole("searchbox", { name: "Поиск по операциям" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Инструменты журнала" })).toBeFocused();
});

test("фильтры и итог учитывают всю ленту, при возврате из чата появляется новый год", async ({ page }) => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: {
      initData: "", platform: "ios", version: "8.0", ready() {}, expand() {},
      onEvent(name, listener) { window.addEventListener("tg-" + name, listener); },
      offEvent(name, listener) { window.removeEventListener("tg-" + name, listener); },
    } };
  });
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783980000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  for (let i = 0; i < 41; i++) {
    await expect(await page.request.post(`${path}/expenses`, { data: {
      category: "parking", date: i ? "2025-03-03" : "2025-01-19", amountKopecks: 10000, comment: `Паркинг №${i}`,
    } })).toBeOK();
  }
  await page.goto("/?tab=journal");
  await openJournal(page);
  await page.getByRole("button", { name: "Инструменты журнала" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "История автомобиля" }).click();
  const history = page.getByRole("region", { name: "История автомобиля" });
  await expect(history.getByRole("status")).toContainText(/4\s100\s₽/);
  const items = history.getByRole("listitem");
  await expect(items).toHaveCount(40);
  await history.getByRole("button", { name: "Показать ещё" }).click();
  await expect(items).toHaveCount(41);
  await history.getByRole("button", { name: "Сначала новые" }).click();
  await expect(items.first()).toContainText("Паркинг №0");
  await history.getByRole("button", { name: /Январь 2025/ }).click();
  await expect(items).toHaveCount(1);

  await expect(await page.request.post(`${path}/expenses`, { data: {
    category: "wash", date: "2026-02-01", amountKopecks: 75000, comment: "Новая мойка",
  } })).toBeOK();
  await page.evaluate(() => window.dispatchEvent(new Event("tg-activated")));
  await expect(history.getByLabel("Год истории")).toHaveValue("2026");
  await expect(items).toHaveText([/Новая мойка/]);
});
