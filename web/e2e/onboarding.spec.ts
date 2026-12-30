import type { Page } from "@playwright/test";
import { expect, expenseAmount, expenseSave, getActiveCar, installTelegramBackButton, openServiceSection, openTools, test } from "./garage.ts";

async function openActivationOverview(page: Page) {
  await openTools(page, "overview");
  return page.getByRole("main");
}

async function openCalendarSettings(page: Page) {
  await openServiceSection(page);
  return page.getByRole("main");
}

async function startSetup(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  const overview = await openActivationOverview(page);
  const start = overview.getByRole("button", { name: /Настроить профиль авто/ });
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport({ ratio: 1 });
  await start.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Настройка машины" })).toBeVisible();
  await expect(dialog.getByLabel("Марка и модель")).toBeVisible();
  return dialog;
}

test("первый вход сохраняет машину один раз при потере ответа и показывает Aha-действия", { tag: "@smoke" }, async ({ page }) => {
  const setup = await startSetup(page, 804001);
  await setup.getByLabel("Марка и модель").fill("Kia Rio");
  await setup.getByLabel("Текущий пробег, км").fill("65 200");
  expect(await setup.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.route("**/onboarding", async (route) => {
    await expect(await route.fetch()).toBeOK();
    await route.abort();
  }, { times: 1 });

  const save = setup.getByRole("button", { name: "Сохранить и продолжить" });
  await save.click();
  await expect(setup.getByRole("alert")).toBeVisible();
  await save.click();

  await expect(setup.getByRole("heading", { name: "Машина настроена" })).toBeVisible();
  await expect(setup.getByRole("button", { name: /Фото чека/ })).toBeVisible();
  await expect(setup.getByRole("button", { name: /Заказ-наряд \(фото или PDF\)/ })).toBeVisible();
  await expect(setup.getByRole("button", { name: /Выписка из банка/ })).toBeVisible();
  await expect(setup.getByRole("button", { name: /Ввести расход вручную/ })).toBeVisible();

  await setup.getByRole("button", { name: "Перейти в гараж" }).click();
  await expect(setup).toBeHidden();

  await page.reload();
  const hero = page.getByRole("tabpanel", { name: "Авто", exact: true });
  await expect(hero).toContainText("Kia Rio");
  await expect(hero).toContainText("65 200");
  await expect(page.getByRole("button", { name: /Настроить машину/ })).toHaveCount(0);

  const { car: savedCar, path } = await getActiveCar(page.request);
  expect(savedCar).toMatchObject({
    name: "Kia Rio",
    onboardingPending: false,
  });
  expect(await (await page.request.get(path)).json()).toMatchObject({
    name: "Kia Rio",
    odometerKm: 65200,
  });
});

test("прогрессивный календарь ТО рассчитывает срок от последнего ТО с валидацией пробега", async ({ page }) => {
  const setup = await startSetup(page, 804002);
  await setup.getByLabel("Марка и модель").fill("Kia Rio");
  await setup.getByLabel("Текущий пробег, км").fill("65 200");
  await setup.getByRole("button", { name: "Сохранить и продолжить" }).click();
  await expect(setup.getByRole("heading", { name: "Машина настроена" })).toBeVisible();
  await setup.getByRole("button", { name: "Перейти в гараж" }).click();
  await expect(setup).toBeHidden();

  const panel = await openCalendarSettings(page);
  await panel.getByRole("button", { name: "Настроить план ТО" }).click();
  await expect(panel.getByRole("button", { name: "От последнего ТО" })).toHaveAttribute("aria-pressed", "true");

  await panel.getByLabel("Дата последнего ТО").fill("2024-01-31");
  await panel.getByLabel("Пробег на ТО, км").fill("66000");
  const savePlan = panel.getByRole("button", { name: "Сохранить календарь" });
  await savePlan.click();
  await expect(panel.getByRole("alert")).toContainText("больше текущего");

  await panel.getByLabel("Пробег на ТО, км").fill("60000");
  await panel.getByLabel("Интервал, мес.").fill("1");
  await panel.getByLabel("Интервал, км").fill("7500");
  await expect(panel).toContainText("29 фев 2024 или 67 500 км");
  await expect(panel).toContainText("ТО просрочено");

  const { path } = await getActiveCar(page.request);
  const historyKeys: string[] = [];
  await page.route(`**${path}/service-logs`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    historyKeys.push(route.request().headers()["idempotency-key"] ?? "");
    if (historyKeys.length !== 1) return route.continue();
    await expect(await route.fetch()).toBeOK();
    await route.abort("connectionreset");
  });
  await savePlan.click();
  await expect(panel.getByText("План ТО сохранён. Осталось сохранить запись о последнем ТО.")).toBeVisible();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel).toContainText("Плановое ТО");
  await expect(page.getByText("Календарь ТО настроен", { exact: true })).toHaveCount(0);

  await page.reload();
  const recovery = await openCalendarSettings(page);
  const retry = recovery.getByRole("button", { name: "Повторить сохранение записи о ТО" });
  await retry.click();
  await expect(retry).toBeHidden();
  expect(historyKeys).toHaveLength(2);
  expect(historyKeys[0]).toBeTruthy();
  expect(historyKeys[1]).toBe(historyKeys[0]);
  expect(await (await page.request.get(path + "/maintenance")).json()).toMatchObject({
    odometerKm: 65200,
    items: [{ dueDate: "2024-02-29", dueOdometerKm: 67500, intervalMonths: 1, intervalKm: 7500 }],
  });
  expect(await (await page.request.get(path + "/service-logs")).json()).toMatchObject({
    items: [{ doneDate: "2024-01-31", odometerKm: 60000 }],
  });
});

test("пропуск настройки сохраняется, а календарь ТО можно начать с выбранной даты без выдуманного ТО", async ({ page }) => {
  const setup = await startSetup(page, 804003);
  await page.keyboard.press("Escape");
  const start = page.getByRole("button", { name: /Настроить профиль авто/ });
  await expect(start).toBeFocused();
  await start.click();
  await setup.getByRole("button", { name: "Пропустить настройку" }).click();
  await expect(setup).toBeHidden();

  await page.reload();
  const overview = await openActivationOverview(page);
  await expect(overview.getByRole("button", { name: /Обновить пробег/ }).first()).toBeVisible();
  await expect(start).toHaveCount(0);
  await page.getByRole("button", { name: /Добавить первый расход/ }).click();
  const expense = page.getByRole("dialog", { name: "Новый расход" });
  await expect(expenseAmount(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(expense).toBeHidden();

  const panel = await openCalendarSettings(page);
  await panel.getByRole("button", { name: "Настроить план ТО" }).click();
  await panel.getByRole("button", { name: "Не помню / ТО ещё не было" }).click();

  const savePlan = panel.getByRole("button", { name: "Сохранить календарь" });
  await savePlan.click();
  await expect(panel.getByRole("alert")).toContainText("Выберите дату");

  await panel.getByLabel("Дата следующего ТО").fill("2027-06-15");
  await savePlan.click();
  await expect(panel).toContainText("Плановое ТО");

  const { path } = await getActiveCar(page.request);
  expect(await (await page.request.get(path + "/maintenance")).json()).toMatchObject({
    items: [{ dueDate: "2027-06-15", lastDoneDate: null, dueOdometerKm: null }],
  });
  expect(await (await page.request.get(path + "/service-logs")).json()).toMatchObject({ items: [] });
});

test("чек-лист активации обновляется по реальным событиям и скрывается после завершения", async ({ page, context }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804004 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await openActivationOverview(page);

  const checklist = page.getByRole("region", { name: "Давайте настроим ваш автомобиль" });
  await expect(checklist).toBeVisible();
  await expect(checklist).toContainText("0 из 3");

  await checklist.getByRole("button", { name: /Настроить профиль авто/ }).click();
  const setup = page.getByRole("dialog");
  await setup.getByLabel("Марка и модель").fill("Skoda Rapid");
  await setup.getByRole("button", { name: "Сохранить и продолжить" }).click();
  await expect(setup.getByRole("heading", { name: "Машина настроена" })).toBeVisible();
  await setup.getByRole("button", { name: "Перейти в гараж" }).click();
  await expect(setup).toBeHidden();
  await expect(checklist).toContainText("1 из 3");

  const today = new Date().toISOString().slice(0, 10);
  await expect(await page.request.post(path + "/expenses", {
    data: { date: today, amountKopecks: 250000, category: "fuel" },
  })).toBeOK();
  await page.reload();
  await openActivationOverview(page);
  await expect(checklist).toContainText("2 из 3");
  const plan = checklist.getByRole("button", { name: /Настроить план ТО/ });
  await expect(plan).toBeEnabled();
  await context.setOffline(true);
  await expect(plan).toBeDisabled();
  await expect(checklist.getByText(/Для остальных действий нужен интернет/)).toBeVisible();
  await context.setOffline(false);
  await expect(plan).toBeEnabled();

  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Плановое ТО", intervalMonths: 12, dueDate: "2027-06-15" },
  })).toBeOK();
  await page.reload();
  const overview = await openActivationOverview(page);
  await expect(overview.getByRole("button", { name: /Обновить пробег/ }).first()).toBeVisible();
  await expect(checklist).toHaveCount(0);
});

test("скрытие чек-листа активации сохраняется после перезагрузки", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804010 } })).toBeOK();
  await page.goto("/");
  await openActivationOverview(page);

  const checklist = page.getByRole("region", { name: "Давайте настроим ваш автомобиль" });
  await expect(checklist).toBeVisible();
  await checklist.getByRole("button", { name: "Скрыть" }).click();
  await expect(checklist).toHaveCount(0);

  await page.reload();
  const overview = await openActivationOverview(page);
  await expect(overview.getByRole("button", { name: /Обновить пробег/ }).first()).toBeVisible();
  await expect(checklist).toHaveCount(0);
});

test("существующий пользователь видит баннер обновлённого интерфейса и закрывает тур", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804011 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", {
    data: { name: "BMW 320i", odometerKm: 42000 },
  })).toBeOK();

  await page.goto("/");
  await openActivationOverview(page);
  const banner = page.getByRole("region", { name: "Обновлённый интерфейс" });
  await expect(banner).toBeVisible();

  await banner.getByRole("button", { name: "Посмотреть" }).click();
  const tour = page.getByRole("dialog", { name: "Обновлённый Чек-ин" });
  await expect(tour.getByRole("heading", { name: "Что нового в интерфейсе" })).toBeVisible();
  for (const name of ["Добавить по чеку", "Открыть план ТО", "Импорт выписки"]) {
    await expect(tour.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(tour.getByText(/Выберите файл выписки на этом устройстве/)).toBeVisible();

  const tourSaved = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/onboarding/tour") && r.request().method() === "PUT",
  );
  await tour.getByRole("button", { name: "Понятно" }).click();
  expect((await tourSaved).ok()).toBe(true);
  await expect(tour).toBeHidden();
  await expect(banner).toHaveCount(0);

  await page.reload();
  const overview = await openActivationOverview(page);
  await expect(overview.getByRole("button", { name: /Обновить пробег/ }).first()).toBeVisible();
  await expect(banner).toHaveCount(0);
});

test("deep links открывают план ТО, паспорт автомобиля и тур по интерфейсу", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804012 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Mazda 3" } })).toBeOK();

  await page.goto("/?action=maintenance_plan");
  await expect(page.getByRole("tab", { name: "Сервис", exact: true })).toHaveAttribute("aria-selected", "true");
  const maintenancePanel = page.getByRole("main");
  await expect(maintenancePanel.getByLabel("Дата последнего ТО")).toBeVisible();
  await expect(maintenancePanel.getByRole("button", { name: "Сохранить календарь" })).toBeVisible();

  await page.goto("/?action=passport");
  const carSheet = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(carSheet).toBeVisible();
  await expect(carSheet.getByRole("heading", { name: "Паспорт машины" })).toBeVisible();

  await page.goto("/?action=tour");
  const tour = page.getByRole("dialog", { name: "Обновлённый Чек-ин" });
  await expect(tour.getByRole("heading", { name: "Что нового в интерфейсе" })).toBeVisible();
});

test("последний заказ-наряд даёт редактируемый черновик и один визит без фиктивного ТО", async ({ page }) => {
  const setup = await startSetup(page, 804006);
  const { path } = await getActiveCar(page.request);
  await setup.getByLabel("Марка и модель").fill("BMW 320Li");
  await setup.getByLabel("Текущий пробег, км").fill("68 250");
  await setup.getByRole("button", { name: "Сохранить и продолжить" }).click();
  await setup.getByRole("button", { name: /Заказ-наряд \(фото или PDF\)/ }).click();
  const order = page.getByRole("dialog", { name: "Последний заказ-наряд" });
  await expect(order.getByLabel("Текст заказ-наряда")).toBeVisible();
  const pdf = "%PDF-1.4\n1 0 obj\nstream\nBT (Дата 09.02.2025) Tj (Пробег 65200 км) Tj (Замена масла 3000) Tj (Итого 3000) Tj ET\nendstream\nendobj\n%%EOF";
  await order.getByLabel("Файл заказ-наряда").setInputFiles({
    name: "history.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf),
  });
  await expect(order.getByLabel("Дата оплаты")).toHaveValue("2025-02-09");
  await expect(order.getByLabel("Пробег на ТО")).toHaveValue("65200");
  await expect(order.getByLabel("Сумма платежа")).toHaveValue("3000");
  const lines = order.getByLabel("Текст заказ-наряда");
  await lines.fill((await lines.inputValue()).replaceAll("3000", "3200"));
  await expect(order.getByLabel("Сумма платежа")).toHaveValue("3200");
  await order.getByLabel("Пробег на ТО").fill("69000");
  await expect(order.getByRole("alert")).toContainText("Проверьте пробег");
  await expect(order.getByRole("button", { name: "Сохранить платёж и проверить работы" })).toBeDisabled();
  await order.getByLabel("Пробег на ТО").fill("65100");
  await order.getByLabel("Дата оплаты").fill("2025-02-10");
  expect(await order.locator(".sheet-body").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  async function items(endpoint: string) {
    const response = await page.request.get(path + endpoint);
    await expect(response).toBeOK();
    return (await response.json()).items;
  }
  const payments = "/expenses?month=2025-02";
  expect(await items(payments)).toEqual([]);
  expect(await items("/service-logs")).toEqual([]);
  await order.getByRole("button", { name: "Сохранить платёж и проверить работы" }).click();
  await expect(setup.getByLabel("Название работы")).toHaveValue("Замена масла");
  await expect(setup.getByLabel("Пробег при визите")).toHaveValue("65100");
  await setup.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(setup.getByText("Визит проведён")).toBeVisible();
  expect(await items(payments)).toMatchObject([{ date: "2025-02-10", amountKopecks: 320000, attachmentCount: 1 }]);
  expect(await items("/service-logs")).toMatchObject([{ title: "Замена масла", doneDate: "2025-02-10", odometerKm: 65100 }]);
  expect(await (await page.request.get(path)).json()).toMatchObject({ odometerKm: 68250 });
});

test("после сбоя распознавания можно продолжить старый платёж без двойного расхода", async ({ page }) => {
  const path = await seedOrderCar(page, 804007);
  const existing = await page.request.post(path + "/expenses", {
    data: { date: "2025-02-10", amountKopecks: 450000, category: "service" },
  });
  await expect(existing).toBeOK();
  const { id } = await existing.json();
  await page.goto("/?action=order");
  const dialog = page.getByRole("dialog");
  await expect(page.getByRole("dialog", { name: "Последний заказ-наряд" })).toBeVisible();
  await page.route("**/estimates/recognize", (route) => route.abort(), { times: 1 });
  const pdf = "%PDF-1.4\n1 0 obj\nstream\nBT (Дата 10.02.2025) Tj (Пробег 63333 км) Tj (Диагностика 4500) Tj ET\nendstream\nendobj\n%%EOF";
  await dialog.getByLabel("Файл заказ-наряда").setInputFiles({
    name: "history.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf),
  });
  await dialog.getByRole("button", { name: "Повторить распознавание" }).click();
  await expect(dialog.getByText(/Такой платёж уже есть/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Сохранить платёж и проверить работы" })).toBeDisabled();
  await dialog.getByRole("button", { name: /Открыть платёж №/ }).click();
  await expect(dialog.getByLabel("Название работы")).toHaveValue("Диагностика");
  await expect(dialog.getByLabel("Пробег при визите")).toHaveValue("63333");
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(dialog.getByText("Визит проведён")).toBeVisible();
  expect((await (await page.request.get(path + "/expenses?month=2025-02")).json()).items).toMatchObject([{ id }]);
});

async function seedOrderCar(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li" } })).toBeOK();
  return path;
}

async function openLastOrder(page: Page, telegramId: number) {
  const path = await seedOrderCar(page, telegramId);
  await page.goto("/?action=order");
  return { path, order: page.getByRole("dialog", { name: "Последний заказ-наряд" }) };
}

test("при замене PDF нового наряда не остаётся ручных правок из старого", async ({ page }) => {
  const { order } = await openLastOrder(page, 804008);
  const upload = (name: string, lines: string) => order.getByLabel("Файл заказ-наряда").setInputFiles({
    name, mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n1 0 obj\nstream\nBT " + lines + " ET\nendstream\nendobj\n%%EOF"),
  });
  const text = order.getByLabel("Текст заказ-наряда");
  const amount = order.getByLabel("Сумма платежа");
  const date = order.getByLabel("Дата оплаты");
  const km = order.getByLabel("Пробег на ТО");
  await upload("first.pdf", "(Дата 09.02.2025) Tj (Пробег 65200 км) Tj (Замена масла 3000) Tj");
  await expect(amount).toHaveValue("3000");
  await text.fill("Замена свечей 3100");
  await amount.fill("3200");
  await date.fill("2025-02-10");
  await km.fill("65300");
  await order.getByRole("button", { name: "Убрать файл и очистить поля" }).click();
  for (const field of [text, amount, date, km]) await expect(field).toHaveValue("");
  await upload("second.pdf", "(Дата 15.03.2025) Tj (Пробег 68200 км) Tj (Диагностика 4500) Tj");
  await expect(text).toHaveValue("Дата 15.03.2025\nПробег 68200 км\nДиагностика 4500");
  await expect(amount).toHaveValue("4500");
  await expect(date).toHaveValue("2025-03-15");
  await expect(km).toHaveValue("68200");
});

test("платёж с другого устройства после предпросмотра открывается без дубля после 409", async ({ page }) => {
  const { order, path } = await openLastOrder(page, 804009);
  await order.getByLabel("Текст заказ-наряда").fill("Дата 15.03.2025\nДиагностика 4500");
  const save = order.getByRole("button", { name: "Сохранить платёж и проверить работы" });
  await expect(save).toBeEnabled();
  const other = await page.request.post(path + "/expenses", {
    data: { date: "2025-03-15", amountKopecks: 450000, category: "service" },
  });
  await expect(other).toBeOK();
  const { id } = await other.json();
  const response = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === path + "/expenses");
  await save.click();
  expect((await response).status()).toBe(409);
  await expect(save).toBeDisabled();
  await order.getByRole("button", { name: "Открыть платёж №" + id }).click();
  await expect(page.getByLabel("Название работы")).toHaveValue("Диагностика");
  const expenses = await page.request.get(path + "/expenses?month=2025-03");
  await expect(expenses).toBeOK();
  expect((await expenses.json()).items).toMatchObject([{ id }]);
});

test("кнопка «Назад» в Telegram закрывает настройку и отправляет событие car_profile:abandoned", async ({ page }) => {
  await installTelegramBackButton(page);
  const setup = await startSetup(page, 804005);
  await setup.getByLabel("Марка и модель").fill("Lada Vesta");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(setup.getByLabel("Марка и модель")).toHaveValue("Lada Vesta");

  const abandoned = page.waitForRequest((r) => {
    if (r.method() !== "POST" || !r.url().endsWith("/api/v1/onboarding/events")) return false;
    const body = r.postDataJSON();
    return body?.step === "car_profile" && body?.outcome === "abandoned";
  });
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await abandoned;
  await expect(setup).toBeHidden();
  await expect(page.getByRole("button", { name: /Настроить профиль авто/ })).toBeVisible();
});

test("first expense without documents or mileage is visible in Expenses and survives reload", { tag: "@smoke" }, async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  const setup = await startSetup(page, 804017);
  const name = setup.getByLabel("Марка и модель");
  await expect(name).toBeInViewport({ ratio: 1 });
  await name.fill("Kia Rio");
  await setup.getByRole("button", { name: "Сохранить и продолжить" }).click();
  const manual = setup.getByRole("button", { name: /Ввести расход вручную/ });
  await expect(manual).toBeInViewport({ ratio: 1 });
  await manual.click();
  const expense = page.getByRole("dialog", { name: "Новый расход" });
  await expense.getByRole("button", { name: "Мойка" }).click();
  await expenseAmount(page).fill("855,75");
  await expenseSave(page).click();
  await expect(expense).toBeHidden();
  await page.reload();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  const expenses = page.getByRole("tabpanel", { name: "Расходы", exact: true });
  await expect(expenses.getByRole("button", { name: /^Мойка/ })).toContainText("855,75");
  const { path } = await getActiveCar(page.request);
  const records = await page.request.get(path + "/expenses?month=2026-12");
  expect((await records.json()).items).toMatchObject([{ amountKopecks: 85575 }]);
});
