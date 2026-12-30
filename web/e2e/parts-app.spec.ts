import type { SessionResponse } from "../../shared/types.ts";
import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, installTelegramBackButton, openCarTab, test } from "./garage.ts";

test("a missing vehicle never falls through to another car, and imported stock keeps its SKU", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8439600 + page.viewportSize()!.width);
  const carId = path.split("/").at(-1)!;
  await page.goto("/parts/?car=999999999&tab=tires");
  const picker = page.getByRole("combobox", { name: "Автомобиль" });
  await expect(page.getByRole("heading", { name: "Автомобиль по ссылке недоступен" })).toBeVisible();
  await expect(picker).toHaveValue("");
  await expect(page.locator(".tire-sets, .parts-view")).toHaveCount(0);
  await picker.selectOption(carId);
  await expect(page.locator(".tire-sets")).toBeVisible();
  await page.getByRole("button", { name: "Запчасти · Autodoc" }).click();
  await page.getByRole("button", { name: "План покупки", exact: true }).click();
  await page.getByText("Импорт из корзины магазина", { exact: true }).click();
  const text = page.getByLabel("Текст корзины или заказа");
  await text.fill(`Название: ${"Я".repeat(116)}\nАртикул: W712-95`);
  await page.getByLabel("Куда сохранить").selectOption("supplies");
  const submit = page.getByRole("button", { name: "Добавить на склад расходников" });
  await expect(submit).toBeDisabled();
  await expect(page.getByText(/Сократите название в тексте заказа/)).toBeVisible();
  await text.fill("Название: Фильтр\nАртикул: W712,95");
  await expect(submit).toBeDisabled();
  await expect(page.getByText(/Не удалось извлечь артикул целиком/)).toBeVisible();
  await text.fill("Название: Фильтр\nАртикул: W712-95");
  const posted = page.waitForResponse(response => response.url().endsWith(path + "/supplies") && response.request().method() === "POST");
  await submit.click();
  const response = await posted;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({ name: "Фильтр SKU: W712-95" });
  await expect(page.locator(".parts-package-list")).toContainText("W712-95");
});

test("fresh Telegram launch opens both tabs and imports a priced winter tire set", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8432601);
  const carId = path.split("/").at(-1)!;
  const signed = new URLSearchParams({ hash: "test-signature", start_param: `c${carId}-tires-wheels` }).toString();
  const response = await page.request.get("/api/v1/auth/session");
  const session: SessionResponse = await response.json();
  expect(session.cars?.map(car => car.id)).toContain(Number(carId));
  await page.route("**/api/v1/auth/session", route => route.fulfill({ json: {
    authenticated: false, isAdmin: false, user: null, authModes: { ...session.authModes, telegramMiniApp: true },
  } }));
  const loginRequests: unknown[] = [];
  await page.route("**/api/v1/auth/telegram/miniapp", route => {
    loginRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: session });
  });

  const garageRequests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/^\/assets\/(App|SessionGate)-.*\.(js|css)$/.test(path)) garageRequests.push(path);
  });
  await page.goto(`/parts/#tgWebAppData=${encodeURIComponent(signed)}`);
  await expect(page.getByRole("combobox", { name: "Автомобиль" })).toHaveValue(carId);
  expect(garageRequests).toEqual([]);
  const tires = page.getByRole("button", { name: "Шины · Колёса Даром" });
  await expect(tires).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Запчасти · Autodoc" }).click();
  await expect(page.getByRole("heading", { name: /^Пакет к ТО/ })).toBeVisible();
  await expect(page).toHaveURL(/zone=wheels/);
  await tires.click();
  expect(loginRequests).toEqual([{ initData: signed }]);

  await page.getByText("Импорт заказа Колёса Даром", { exact: true }).click();
  await page.getByLabel("Текст корзины или заказа").fill("Размер: 225/45 R18\nNokian Hakkapeliitta 10\nАртикул: N225\nЦена: 12 345,67 ₽");
  const destination = page.getByLabel("Куда сохранить");
  await expect(destination).toHaveValue("tires");
  await expect(destination.getByRole("option")).toHaveCount(3);
  await page.getByRole("combobox", { name: "Сезон", exact: true }).selectOption("winter");
  await page.getByLabel("Записать расход на шины").check();
  let sets = 0;
  const keys: string[] = [];
  page.on("request", request => {
    if (request.method() === "PUT" && request.url().endsWith(path + "/tires/sets/winter")) sets++;
    if (request.method() === "POST" && request.url().endsWith(path + "/expenses")) {
      keys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await page.route("**" + path + "/expenses", async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  }, { times: 1 });
  await page.getByRole("button", { name: "Сохранить как комплект шин" }).click();
  await expect(page.getByRole("alert")).toContainText("Не удалось подтвердить запись расхода");
  await page.getByRole("button", { name: "Запчасти · Autodoc" }).click();
  await expect(page.getByRole("heading", { name: /^Пакет к ТО/ })).toBeVisible();
  await tires.click();
  await expect(page.getByLabel("Текст корзины или заказа")).toHaveValue(/N225/);
  await expect(page.getByRole("combobox", { name: "Сезон", exact: true })).toHaveValue("winter");
  await page.getByRole("button", { name: "Повторить запись расхода" }).click();
  await expect(page.getByText("Комплект шин сохранён.")).toBeVisible();
  expect(sets).toBe(1);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);

  const tiresResponse = await (await page.request.get(path + "/tires")).json();
  const expensesResponse = await (await page.request.get(path + "/expenses")).json();
  expect(expensesResponse.items).toHaveLength(1);
  const [expense] = expensesResponse.items;
  expect(expense).toMatchObject({ category: "tires", amountKopecks: 1234567 });
  expect(tiresResponse.sets).toContainEqual(expect.objectContaining({
    season: "winter", model: "Nokian Hakkapeliitta 10", size: "225/45 R18",
    purchaseDate: expense.date,
  }));
});

test("replacing seasonal tires requires review and can keep the original purchase without charging again", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8435609 + page.viewportSize()!.width);
  const date = "2026-02-12";
  const existing = await page.request.post(path + "/expenses", { data: {
    category: "tires", date, amountKopecks: 3150000, comment: "Летний комплект",
  } });
  await expect(existing).toBeOK();
  const purchaseExpenseId = (await existing.json()).id;
  const details = { model: "Previous model", size: "205/60 R16", storageLocation: "Стеллаж", purchaseExpenseId,
    purchaseDate: date, lifespanKm: 46000 };
  await expect(await page.request.put(path + "/tires/sets/summer", { data: details })).toBeOK();
  await page.goto(`/parts/?car=${path.split("/").at(-1)}&tab=tires`);
  await page.getByText("Импорт заказа Колёса Даром", { exact: true }).click();
  const order = page.locator("details.own-card[open]");
  await order.getByLabel("Текст корзины или заказа").fill("Michelin Pilot Sport 5 225/45 R18 4 шт. 9 400 ₽");
  await expect(order).toContainText("Previous model");
  await expect(order).toContainText(/9\s400,00\s₽ за штуку/);
  const save = order.getByRole("button", { name: "Сохранить как комплект шин" });
  await expect(save).toBeDisabled();
  const log = order.getByLabel("Записать расход на шины");
  await log.check();
  await expect(order).toContainText(/В журнале появится расход 37\s600,00\s₽ за /);
  await order.getByLabel("Заменить сохранённый комплект").check();
  await expect(save).toBeEnabled();
  await order.getByLabel("Сохранить дату покупки, расход и ресурс").check();
  await expect(save).toBeDisabled();
  await expect(log).not.toBeChecked();
  await expect(log).toBeDisabled();
  await order.getByLabel("Заменить сохранённый комплект").check();
  await save.click();
  await expect(order).toContainText("Комплект шин сохранён.");
  const sets = (await (await page.request.get(path + "/tires")).json()).sets;
  expect(sets).toContainEqual(expect.objectContaining({
    ...details, season: "summer", model: "Michelin Pilot Sport 5", size: "225/45 R18",
  }));
  expect((await (await page.request.get(path + "/expenses")).json()).items).toHaveLength(1);
});

test("Telegram Back restores the installation and the selected USD car owns its payment", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await installTelegramBackButton(page);
  await loginWithCar(page.request, 987654332);
  const response = await page.request.post("/api/v1/cars", { data: { name: "Honda Civic", currency: "USD" } });
  await expect(response).toBeOK();
  const { car } = await response.json();
  await page.goto(`/parts/?car=${car.id}&tab=tires`);
  await expect(page.locator(".tire-set-row").first()).toBeVisible();
  await expect(page.getByText("Импорт заказа Колёса Даром", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Запчасти · Autodoc" }).click();
  await page.getByRole("button", { name: "Записать установку" }).click();
  const name = page.getByLabel("Деталь и положение");
  const sku = page.getByLabel("Артикул", { exact: true });
  const price = page.getByLabel("Цена детали, USD");
  await name.fill("Фильтр");
  await sku.fill("A-42");
  await price.fill("45");
  const keep = page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" });
  await page.locator(".parts-view").getByRole("button", { name: "Отмена" }).click();
  await keep.click();
  await expect(name).toHaveValue("Фильтр");
  await page.getByRole("button", { name: "Гараж", exact: true }).click();
  await keep.click();
  await expect(price).toHaveValue("45");
  await page.getByRole("button", { name: "Шины · Колёса Даром" }).click();
  await expect(page.locator(".tire-set-row").first()).toBeVisible();
  await page.getByRole("button", { name: "Запчасти · Autodoc" }).click();
  await expect(name).toHaveValue("Фильтр");
  await expect(sku).toHaveValue("A-42");
  await expect(price).toHaveValue("45");
  const open = page.getByRole("button", { name: "Перейти к визиту" });
  await open.click();
  const visit = page.getByRole("dialog", { name: "Визит на СТО" });
  const amount = visit.getByLabel("Сумма платежа, USD");
  await expect(amount).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await expect(visit).toBeHidden();
  await expect(page).toHaveURL(/\/parts\//);
  await expect(name).toHaveValue("Фильтр");
  await expect(sku).toHaveValue("A-42");
  await expect(price).toHaveValue("45");
  await open.click();
  await amount.fill("50");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(amount).toHaveValue("50");
  const written = page.waitForResponse(res => res.url().endsWith(`/cars/${car.id}/expenses`) && res.request().method() === "POST");
  await visit.getByRole("button", { name: "Сохранить", exact: true }).click();
  const expense = await written;
  expect(expense.ok()).toBe(true);
  expect(expense.request().postDataJSON()).toMatchObject({ ledgerCurrency: "USD", amountKopecks: 5000 });
});

test("Garage stock and service zones link to Parts", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8432602);
  const carId = path.split("/").at(-1)!;
  await page.route("**" + path + "/supplies", route => route.fulfill({ json: {
    items: [
      { id: 1, name: "Пустой запас", location: "garage", unit: "pcs", quantity: 0, purchaseDate: "2026-01-01", expenseId: null },
      { id: 2, name: "Фильтр SKU: 00-42", location: "garage", unit: "pcs", quantity: 1, purchaseDate: "2026-01-01", expenseId: null },
    ],
  } }));
  await page.goto("/");
  await openCarTab(page);
  const restock = page.getByRole("link", { name: "Докупить →" });
  await expect(restock).toHaveCount(2);
  await expect(restock.first()).toHaveAttribute("href", `/parts/?car=${carId}&tab=parts&supply=1`);
  await expect(restock.last()).toHaveAttribute("href", `/parts/?car=${carId}&tab=parts&supply=2`);
  await restock.last().click();
  const position = page.locator(".parts-view");
  await expect(position.getByLabel("Деталь и положение")).toHaveValue("Фильтр");
  await expect(position.getByLabel("Артикул", { exact: true })).toHaveValue("00-42");
  await position.getByRole("button", { name: "Подобрать деталь" }).click();
  await expect(position.getByLabel("Артикул", { exact: true })).toHaveValue("00-42");
  await expect(position.getByRole("link", { name: "Autodoc ↗", exact: true }))
    .toHaveAttribute("href", "https://www.autodoc.ru/price?article=00-42");
  await page.goto("/");
  await openCarTab(page);

  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
  await page.getByRole("button", { name: /^Колёса(?: |$)/ }).click();
  const zoneParts = page.getByRole("link", { name: "Открыть в Запчастях →" });
  await expect(zoneParts).toHaveAttribute("href", `/parts/?car=${carId}&tab=parts&zone=wheels`);
  await expect(page.getByRole("button", { name: "Детали и артикулы", exact: true })).toBeVisible();
  await zoneParts.click();
  await expect(page.getByRole("heading", { name: /^Пакет к ТО/ })).toBeVisible();
});

test("first tire installation shows the starting odometer before and after saving", async ({ page, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8432603 + page.viewportSize()!.width);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  await page.goto(`/parts/?car=${path.split("/").at(-1)}&tab=tires`);
  const form = page.locator(".tire-quick-prompt");
  const save = form.getByRole("button", { name: "Сохранить установку" });
  await expect(save).toBeDisabled();
  const odometer = form.locator('[name="odometerKm"]');
  await expect(odometer).toHaveValue(/84\s312/);
  await odometer.fill("84312");
  await expect(odometer).toHaveValue("84312");
  await form.getByRole("button", { name: "Зимние" }).click();
  await expect(odometer).toHaveValue(/84\s312/);
  await expect(form.getByRole("group", { name: "Дата переобувки" })).toBeVisible();
  await expect(form).toContainText("Отсчёт с 84 312 км");
  await expect(page.locator(".tire-set-row").filter({ hasText: "Зимние" })).toContainText("Не сохранено");
  const summer = page.locator(".tire-set-row").filter({ hasText: "Летние" });
  await expect(summer).toContainText("Указать данные");
  await expect(summer).not.toContainText("Пробег неизвестен");
  await context.setOffline(true);
  await expect(save).toBeDisabled();
  await expect(form).toContainText("Нет подключения к интернету");
  await context.setOffline(false);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(form).toBeHidden();
  await page.reload();
  const winter = page.locator(".tire-set-row").filter({ hasText: "Зимние" });
  await expect(winter).toContainText("Установлены при 84 312 км");
  await expect(winter).not.toContainText("Не сохранено");
});

test("empty service kit stays compact until a part number is available", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8434603 + page.viewportSize()!.width);
  await page.goto(`/parts/?car=${path.split("/").at(-1)}&tab=parts`);
  const kit = page.locator("[data-empty-kit]");
  await expect(kit).toContainText("Нет артикулов");
  await expect(page.locator(".parts-content > section").first().locator(".parts-view")).toBeVisible();
  await expect(page.locator(".parts-view > strong")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Запланировать покупку" })).toHaveCount(1);
  await page.route("**" + path + "/supplies", route => route.fulfill({ json: {
    items: [{ id: 1, name: "Фильтр SKU: AB123", location: "garage", unit: "pcs", quantity: 1, purchaseDate: "2026-01-01", expenseId: null }],
  } }));
  await page.reload();
  await expect(page.locator(".parts-package-list")).toContainText("AB123");
  await expect(kit).toHaveCount(0);
});
