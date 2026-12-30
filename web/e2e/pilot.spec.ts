import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";
import type { Locator, Page } from "@playwright/test";
import type { CarOption, PilotBoard, PilotDraft, PilotOption, PilotPartner, PilotRequest } from "../../shared/types.ts";

async function enablePilot(page: Page, editor?: CarOption) {
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: {
      ...session, features: { ...session.features, pilot: true },
      ...(editor && { cars: [editor] }),
    } });
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
});

test("без партнёров доступны личные дела и ремонты без запросов к сервисам", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 8751000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const pilotRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(path + "/pilot")) pilotRequests.push(request.url());
  });
  await expect(await page.request.post(path + "/maintenance", {
    data: { title: "Замена масла", kind: "service", intervalMonths: 12, dueDate: "2025-10-01" },
  })).toBeOK();
  await expect(await page.request.post(path + "/issues", { data: { title: "Шум в салоне" } })).toBeOK();
  await page.goto("/?tab=maintenance");
  await openServiceSection(page);
  await page.getByRole("button", { name: /^Замена масла/ }).click();
  await expect(page.getByRole("button", { name: "Отметить выполненным" })).toBeVisible();
  await expect(page.locator('.maintenance-sheet-summary time[datetime="2025-10-01"]')).toBeVisible();
  const recurrence = page.locator(".maintenance-recurrence");
  await expect(recurrence.locator('[name="intervalMonths"]')).toBeHidden();
  await recurrence.locator("summary").click();
  await expect(recurrence.locator('[name="intervalMonths"]')).toHaveValue("12");
  await expect(page.getByRole("button", { name: "Организовать ТО" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openServiceSection(page, "Проблемы");
  await page.getByRole("button", { name: /^Шум в салоне/ }).click();
  await expect(page.getByRole("button", { name: "Найти сервис" })).toHaveCount(0);
  await page.getByRole("button", { name: "Записать ремонт и закрыть" }).click();
  await expect(page.locator(".maintenance-sheet-summary")).toContainText("Шум в салоне");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Шум в салоне/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Организовать ТО|Мои заявки/ })).toHaveCount(0);
  expect(pilotRequests).toEqual([]);
});

test("семейный редактор не получает заявки даже при включённом пилоте", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 8753000 + page.viewportSize()!.width } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  const editor: CarOption = { ...car, accessRole: "editor", writesAllowed: true };
  await enablePilot(page, editor);
  await page.route("**/api/v1/cars", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), cars: [editor] } });
  });
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), ...editor, pilotEnabled: true } });
  });
  const requests: string[] = [];
  page.on("request", (req) => { if (req.url().includes(path + "/pilot")) requests.push(req.url()); });
  await page.goto("/?tab=maintenance");
  await openServiceSection(page);
  await expect(page.getByRole("button", { name: "Обновить пробег" })).toBeEnabled();
  await openServiceSection(page, "Проблемы");
  await expect(page.getByRole("button", { name: /Организовать ТО|Мои заявки/ })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("владелец сравнивает комплект и ТО под ключ, согласует изменения и проверяет наряд", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 8750000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.patch(path, { data: { name: "BMW 530i", spec: "2020" } })).toBeOK();
  const item = await page.request.post(`${path}/maintenance`, {
    data: { title: "Замена масла", kind: "service", intervalMonths: 12, dueDate: "2025-10-01" },
  });
  await expect(item).toBeOK();
  const { id } = await item.json();
  const supply = await page.request.post(`${path}/supplies`, {
    headers: { "Idempotency-Key": "stock" },
    data: { name: "Масляный фильтр", location: "garage", unit: "pcs", quantity: 1 },
  });
  await expect(supply).toBeOK();
  const { id: supplyId } = await supply.json();
  const expense = await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 950000, date: "2026-03-07", comment: "Оплата в СТО" },
  });
  await expect(expense).toBeOK();
  const { id: expenseId } = await expense.json();
  await enablePilot(page);
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), pilotEnabled: true } });
  });
  const partner: PilotPartner = { id: "a", kind: "service", name: "Мастерская", address: "Казань, центр" };
  const other: PilotPartner = { id: "d", kind: "service", name: "Автосервис", address: "Казань, север" };
  const shop: PilotPartner = { id: "b", kind: "shop", name: "Запчасти", address: "Казань" };
  const board: PilotBoard = {
    partners: [partner, other, shop, { id: "c", kind: "care", name: "Уход", address: "Казань" }],
    requests: [], washDay: "2030-03-04",
  };
  const scope = "Масло и фильтр";
  const note = "Утром в субботу";
  const labor = { id: 7, partner, laborKopecks: 800000, slot: "2026-03-07T11:00", details: scope };
  const full = { id: 8, partner: other, turnkeyKopecks: 4000000, turnkeyLaborKopecks: 1000000, slot: "2026-03-07T11:30" };
  const part = { index: 0, sku: "OIL-5W30", original: true, compatible: true, priceKopecks: 2900000 };
  const parts = { id: 9, partner: shop, slot: "2026-03-07T10:00", deliveryKopecks: 50000, parts: [part] };
  const turnkey: PilotOption = { offerId: full.id, mode: "turnkey", totalKopecks: 4000000 };
  const basket: PilotOption = {
    offerId: labor.id, mode: "basket", totalKopecks: 3750000, purchases: [{ offerId: parts.id, ...part }],
  };
  const revision = { id: 11, amountKopecks: 900000, details: "Замена масла и фильтра, проверка течи" };
  const report = { date: "2026-03-07", amountKopecks: 950000, warrantyMonths: 12, details: "Заменили масло, фильтр и прокладку" };
  const payments = [{ expenseId, amountKopecks: 950000 }, { amountKopecks: 2950000 }];
  let key: string | undefined;
  await page.route(`**${path}/pilot`, async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: board });
    const draft = request.postDataJSON() as PilotDraft;
    expect(draft).toEqual({
      kind: "maintenance", sourceId: id, class: "", scope, note, partners: ["a", "d", "b"],
      expectedTitle: "Замена масла", expectedVehicle: "BMW 530i 2020",
      needs: [
        { name: "Моторное масло", unit: "ml", quantity: 4500 },
        { name: "Масляный фильтр", unit: "pcs", quantity: 1, supplyId, fromStock: 1 },
      ],
    });
    if (!key) {
      key = request.headers()["idempotency-key"];
      expect(key).toBeTruthy();
      return route.abort("connectionreset");
    }
    expect(request.headers()["idempotency-key"]).toBe(key);
    board.requests = [{ ...draft, id: 9, vehicle: "BMW 530i 2020", title: "Замена масла", state: "open", offers: [], options: [] }];
    return route.fulfill({ json: board.requests[0] });
  });
  await page.route(`**${path}/pilot/9/*`, async (route) => {
    const command = route.request().url().split("/").at(-1);
    const saved = board.requests[0]!;
    const input = route.request().postDataJSON();
    if (command === "book") {
      expect(input).toEqual(basket);
      board.requests = [{ ...saved, booking: basket, options: [], state: "booked" }];
    } else if (command === "agree") {
      expect(input).toEqual({ revision });
      board.requests = [{ ...saved, revision: undefined, agreement: revision }];
    } else if (command === "reject") {
      expect(input).toEqual({ report, supplies: [] });
      board.requests = [{ ...saved, report: undefined, state: "booked" }];
    } else {
      expect(command).toBe("confirm");
      expect(input).toEqual({ report, supplies: [{ supplyId, quantity: 1 }], payments, odometerKm: 42000, acceptChanges: true });
      board.requests = [{ ...saved, state: "confirmed", logId: 25, payments: payments.map((p, i) => ({ ...p, expenseId: expenseId + i })) }];
    }
    return route.fulfill({ json: board.requests[0] });
  });

  await page.clock.setFixedTime(new Date("2026-03-06T09:00:00Z"));
  await page.goto(`/?tab=maintenance&item=${id}`);
  const sheet = page.getByRole("dialog");
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  async function refresh(patch: Partial<PilotRequest>) {
    board.requests = [{ ...board.requests[0]!, ...patch }];
    await button("Обновить").click();
  }
  async function checkLayout(name: string, start: Locator) {
    expect(await sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env.PILOT_SCREENSHOTS !== "1" || page.viewportSize()?.width !== 320) return;
    await start.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await page.screenshot({ path: `../ops/screenshots/pilot/${name}.png`, animations: "disabled" });
  }
  await button("Организовать ТО").press("Enter");
  await sheet.getByLabel("Объём работ").fill(scope);
  await sheet.getByLabel("Количество · Моторное масло").fill("4,5");
  await sheet.getByRole("button", { name: /Взять из запасов/ }).click();
  await expect(sheet.getByText(/Покупать не нужно/)).toBeVisible();
  for (const p of [shop, partner, other]) await sheet.getByRole("checkbox", { name: new RegExp(p.name) }).check();
  const consent = sheet.getByLabel(/Разрешаю передать/);
  await expect(button("Запросить предложения")).toBeDisabled();
  await consent.check();
  await sheet.getByLabel("Пожелания к работе и времени").fill(note);
  await expect(consent).not.toBeChecked();
  const preview = sheet.getByRole("region", { name: "Что получат партнёры" });
  for (const text of [scope, note, "BMW 530i 2020", "Мастерская", "Автосервис", "Запчасти"]) await expect(preview).toContainText(text);
  await expect(preview.getByText(/1\. Моторное масло · 4500 мл/)).toHaveCount(2);
  await expect(preview.getByText(/2\. Масляный фильтр · 1 шт/)).toHaveCount(1);
  await consent.check();
  await checkLayout("consent", preview);
  await page.context().setOffline(true);
  await expect(button("Запросить предложения")).toBeDisabled();
  await page.context().setOffline(false);
  await button("Запросить предложения").click();
  await button("Повторить").click();
  await expect(sheet.getByText("Сбор предложений")).toBeVisible();
  const options = sheet.locator(".pilot-card-option summary");
  await expect(sheet.getByText(/Свободных окон пока нет/)).toBeVisible();
  await expect(options).toHaveCount(0);
  await refresh({ offers: [full, labor], options: [turnkey] });
  await expect(sheet.getByText(/Итого пока неизвестно/)).toBeVisible();
  await expect(options).toHaveText([/Под ключ.*40\s000\s₽/]);
  await expect(sheet.getByText(/Минимум среди полных/)).toHaveCount(0);
  await refresh({ offers: [full, labor, parts], options: [basket, turnkey] });
  await expect(options).toHaveText([/Работа и корзина.*37\s500\s₽/, /Под ключ.*40\s000\s₽/]);
  await expect(options.first()).toContainText("Минимум среди полных");
  await checkLayout("comparison", sheet.locator(".pilot-card-offer").first());
  await options.last().click();
  const breakdown = sheet.locator(".pilot-card-option[open]");
  for (const text of ["10 000 ₽", "30 000 ₽", "СТО проверит совместимость"]) await expect(breakdown).toContainText(text);
  await expect(breakdown).not.toContainText(part.sku);
  await checkLayout("turnkey", breakdown);
  await options.last().click();
  await options.first().click();
  for (const text of ["8 000 ₽", "29 000 ₽", "500 ₽", "OIL-5W30", "10:00"]) await expect(breakdown).toContainText(text);
  await checkLayout("basket", breakdown);
  await sheet.getByRole("button", { name: /Записаться/ }).click();
  await expect(sheet.getByText("Запись оформлена")).toBeVisible();
  await refresh({ revision });
  await expect(sheet).toContainText("38 500 ₽");
  await expect(sheet).toContainText(revision.details);
  await checkLayout("revision", sheet.locator(".pilot-card-terms").first());
  await button("Согласовать изменения").click();
  await expect(sheet.getByText("Новые условия согласованы")).toBeVisible();
  await page.clock.setFixedTime(new Date("2026-03-07T10:00:00Z"));
  await refresh({ report, state: "reported" });
  await button("Вернуть на исправление").click();
  await expect(sheet.getByText("Запись оформлена")).toBeVisible();
  await refresh({ report, state: "reported" });
  await expect(sheet).toContainText(report.details);
  await expect(sheet).toContainText("39 000 ₽");
  await expect(sheet).toContainText("38 500 ₽");
  await expect(sheet).toContainText("12 мес.");
  const duplicate = sheet.getByRole("checkbox", { name: "Это отдельные расходы" });
  await expect(duplicate).toBeVisible();
  await expect(duplicate).not.toBeChecked();
  await checkLayout("report", sheet.locator(".pilot-card-terms").first());
  await checkLayout("duplicate", sheet.locator(".pilot-card-payment").first());
  await sheet.getByLabel("Платёж 1", { exact: true }).selectOption(String(expenseId));
  await expect(duplicate).toBeHidden();
  await sheet.getByLabel(/Пробег при визите/).fill("42000");
  const confirm = button("Подтвердить и записать в гараж");
  await expect(confirm).toBeDisabled();
  await sheet.getByLabel(/Подтверждаю изменения/).check();
  await expect(confirm).toBeEnabled();
  const shopPayment = sheet.getByLabel("Сумма платежа 2, ₽");
  await shopPayment.fill("29000");
  await expect(confirm).toBeDisabled();
  await shopPayment.fill("29500");
  await expect(confirm).toBeEnabled();
  await checkLayout("payments", sheet.getByText("Фактические платежи"));
  await checkLayout("confirmation", sheet.getByText("Уже в журнале", { exact: true }));
  await confirm.click();
  await expect(sheet.getByText("Визит подтверждён")).toBeVisible();
  await button("Новая заявка").click();
  await sheet.getByLabel("Что нужно сделать").selectOption("wash");
  await expect(sheet.getByRole("link", { name: "Open-Meteo" })).toBeVisible();
  await expect(sheet.getByLabel(/Мастерская/)).toHaveCount(0);
});

test("последняя студия приостановила приём во время заполнения заявки", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 8752000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await enablePilot(page);
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), pilotEnabled: true } });
  });
  const studio: PilotPartner = { id: "c", kind: "care", name: "Студия", address: "Казань" };
  let paused = false;
  await page.route(`**${path}/pilot`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { partners: paused ? [] : [studio], requests: [] } });
    }
    paused = true;
    return route.fulfill({ status: 400, json: { code: "validation_error", message: "Студия на паузе" } });
  });
  await page.goto("/?tab=maintenance");
  await openServiceSection(page, "Проблемы");
  await page.getByRole("button", { name: /Организовать ТО/ }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Класс автомобиля").selectOption("Седан");
  await sheet.getByLabel(/Студия/).check();
  await sheet.getByLabel(/Разрешаю передать/).check();
  await sheet.getByRole("button", { name: "Запросить предложения" }).click();
  await expect(sheet.getByText(/Партнёры пока не принимают/)).toBeVisible();
  paused = false;
  await sheet.getByRole("button", { name: "Проверить ещё раз" }).click();
  await expect(sheet.getByRole("button", { name: "Запросить предложения" })).toBeDisabled();
  await expect(sheet.getByLabel(/Студия/)).not.toBeChecked();
  await sheet.getByLabel("Класс автомобиля").selectOption("Седан");
  await sheet.getByLabel(/Студия/).check();
  await expect(sheet.getByLabel(/Разрешаю передать/)).not.toBeChecked();
  await expect(sheet.getByRole("button", { name: "Запросить предложения" })).toBeDisabled();
});
