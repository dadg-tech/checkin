import { expect, expenseAmount, expenseSave, getActiveCar, openCarTab, test } from "./garage.ts";

test.use({ timezoneId: "Pacific/Kiritimati" });

test("поездка переживает повтор старта и считает только расходы между стартом и финишем", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 745860000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/odometer`, { data: { odometerKm: 80500 } })).toBeOK();
  const parking = () => page.request.post(`${path}/expenses`, {
    data: { category: "parking", amountKopecks: 9900 },
  });
  await expect(await parking()).toBeOK();
  await page.goto("/");
  await openCarTab(page);

  const open = page.getByRole("button", { name: /Режим путешествия/ });
  const sheet = page.getByRole("dialog");
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  const start = button("Начать поездку");
  const name = "Москва — Тула";
  await open.press("Enter");
  await start.click();
  await expect(sheet.getByLabel("Пробег на старте, км")).toHaveValue(/80\s?500/);
  await sheet.getByLabel("Название поездки").fill(name);
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(sheet.getByLabel("Название поездки")).toHaveValue(name);
  const budget = sheet.getByLabel("Бюджет, ₽");
  await budget.fill("1,234");
  await start.click();
  await expect(budget).toHaveAttribute("aria-invalid", "true");
  await budget.fill("2 200,75");
  expect(await sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // The trip has committed, but the client never received the response.
  await page.route(`**${path}/trips`, async (route) => {
    expect(route.request().postDataJSON().utcOffsetMinutes).toBe(840);
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  }, { times: 1 });
  await start.click();
  await expect(sheet.getByRole("alert")).toBeVisible();
  await expect(sheet.getByLabel("Название поездки")).toBeDisabled();
  await button("Повторить").click();
  await expect(sheet).toContainText(name);
  await button("Добавить расход").click();
  const expense = page.getByRole("dialog", { name: "Новый расход" });
  await expense.getByRole("button", { name: "Мойка" }).click();
  await expense.getByRole("combobox", { name: "Поездка" }).selectOption({ label: name + " · активная" });
  await expenseAmount(page).fill("1200,50");
  await expenseSave(page).click();
  await expect(open).toContainText(/1\s200,50\s₽/);

  await page.reload();
  await openCarTab(page);
  await expect(open).toContainText(name);
  await open.press("Space");
  await expect(sheet).toContainText(/1\s000,25\s₽/);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await button("Завершить поездку").click();
  const finish = sheet.getByLabel("Пробег на финише, км");
  await finish.fill("80499");
  await button("Подтвердить финиш").click();
  await expect(finish).toHaveAttribute("aria-invalid", "true");
  await finish.fill("80600");
  await expect(sheet.getByRole("status")).toContainText(/100\sкм/);
  await button("Подтвердить финиш").click();
  await expect(sheet).toContainText(/100\sкм/);
  await expect(sheet).toContainText(/12,01\s₽/);
  expect(await sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button("Закрыть").click();

  await expect(await parking()).toBeOK();
  await page.reload();
  await openCarTab(page);
  await open.click();
  await sheet.getByRole("button", { name: new RegExp(name) }).click();
  await expect(sheet).toContainText(/1\s200,50\s₽/);
  await expect(sheet).toContainText("Мойка");
  await button("Все записи").press("Enter");
  const rows = sheet.locator(".operation-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Мойка");
  await rows.first().click();
  await expect(page.getByRole("dialog", { name: "Изменить расход" })).toBeVisible();
  await expect(expenseAmount(page)).toHaveValue(/1200[.,]50/);

  const response = await page.request.get(`${path}/trips`);
  await expect(response).toBeOK();
  expect((await response.json()).items).toMatchObject([{
    name, budgetKopecks: 220075, totalKopecks: 120050, entryCount: 1, distanceKm: 100, costPerKmKopecks: 1201,
  }]);
});

test("после финиша на другом устройстве гараж обновляет поездку без перезагрузки", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 745870000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const name = "К озеру";
  const start = await page.request.post(`${path}/trips`, {
    headers: { "Idempotency-Key": "lake" },
    data: { name, odometerKm: 80500, budgetKopecks: 250000 },
  });
  await expect(start).toBeOK();
  const { id } = await start.json();
  await expect(await page.request.post(`${path}/expenses`, {
    data: { category: "fuel", amountKopecks: 250001, liters: 42, odometerKm: 80625 },
  })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const open = page.getByRole("button", { name: /Режим путешествия/ });
  await expect(open).toContainText(/125\sкм/);
  await open.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText(/Перерасход 0,01\s₽/);
  await expect(sheet).toContainText(/42\sл/);
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await expect(await page.request.post(`${path}/trips/${id}/finish`, {
    data: { odometerKm: 80750 },
  })).toBeOK();
  await open.click();
  await expect(sheet.getByRole("button", { name: /К озеру/ })).toContainText(/250\sкм/);
  await sheet.getByRole("button", { name: "Начать поездку", exact: true }).click();
  await expect(sheet.getByLabel("Пробег на старте, км")).toHaveValue("80750");
  await sheet.getByRole("button", { name: "Назад", exact: true }).click();
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await expect(page.locator(".trip-entry")).toHaveCount(0);
  await expect(open).not.toContainText(name);
});

test("new trip keeps the selected car name, distance unit and odometer together", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 745870000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const name = "Mercedes-Benz E-Class All-Terrain 4MATIC";
  await expect(await page.request.put(path + "/onboarding", { data: { name, odometerKm: 123456 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator("[data-trip-new]").click();
  const field = page.locator("[data-trip-form] label").filter({ has: page.locator('[name="km"]') });
  await expect(field).toContainText(name);
  await expect(field).toContainText("Одометр на старте, км");
  await expect(field.locator("input")).toHaveValue(/123\s456/);
  expect(await field.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const close = page.locator(".road-trip-form-sheet .panel-close");
  await close.click();
  await expect(field).toBeHidden();
  await page.locator("[data-trip-new]").click();
  await field.locator("input").fill("123789");
  await page.locator('[name="budget"]').focus();
  await close.click();
  const confirm = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(field.locator("input")).toHaveValue(/123\s789/);
  await expect(field).toContainText(name);
  await page.locator('[name="route"]').fill("Казань — Самара");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/trips") && r.request().method() === "POST");
  await page.locator("[data-trip-form] button[type=submit]").click();
  expect(await (await saved).json()).toMatchObject({ startOdometerKm: 123789 });
});

test("road pencil keeps record sources before a trip and adds a trip expense after start", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 745875000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  const pencil = page.locator(".tab-plus");
  await expect(pencil).toHaveAccessibleName("Новая запись");
  await expect(pencil).toBeEnabled();
  await pencil.press("ArrowUp");
  await expect(page.getByRole("menuitem")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await pencil.click();
  const composer = page.getByRole("dialog", { name: "Новая запись" });
  await expect(composer).toBeVisible();
  await composer.getByRole("button", { name: "Отмена" }).click();
  await page.locator("[data-trip-new]").click();
  await page.locator('[name="route"]').fill("Казань — Самара");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/trips") && r.request().method() === "POST");
  await page.locator("[data-trip-form] button[type=submit]").click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const { id: tripId } = await response.json();
  await expect(pencil).toHaveAccessibleName("Расход в поездке");
  const trip = page.getByRole("region", { name: "Казань — Самара" });
  const expense = page.getByRole("dialog", { name: "Новый расход" });
  for (const opener of [pencil, trip.getByRole("button", { name: "Добавить расход" })]) {
    await opener.click();
    await expect(expense.getByRole("combobox", { name: "Поездка" })).toHaveValue(String(tripId));
    await expect(expense).toContainText("Казань — Самара");
    await page.keyboard.press("Escape");
    await expect(expense).toBeHidden();
  }
});
