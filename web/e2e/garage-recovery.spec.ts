import type { Page } from "@playwright/test";
import { expect, getActiveCar, installTelegramBackButton, openCarSettings, test } from "./garage.ts";

async function prepare(page: Page, account: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: account + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  return path;
}

async function telegramBack(page: Page) {
  await expect.poll(() => page.evaluate(() => window.Telegram?.WebApp?.BackButton?.isVisible)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
}

test("garage shows a missing summary alongside a real expense and retries without changing months", async ({ page }) => {
  const path = await prepare(page, 749681000);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 95000, date: "2026-12-12" },
  })).toBeOK();
  let available = false;
  await page.route("**" + path + "/summary?*", route => available ? route.continue()
    : route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Unavailable" } } }));
  await page.goto("/");
  const total = page.getByRole("button", { name: /^Итог за месяц/ });
  const failure = page.locator('[data-status="error"]').filter({ hasText: "Не удалось загрузить сводку расходов" });
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(total).toContainText("Нет данных");
  await expect(total).not.toContainText(/0\s*₽/);
  await expect(page.locator(".home-month-latest")).toContainText(/950\s*₽/);
  available = true;
  await failure.getByRole("button", { name: "Повторить" }).click();
  await expect(total).toContainText(/950\s*₽/);
  await expect(failure).toHaveCount(0);
  const parking = page.locator(".home-quick-label").filter({ hasText: "Парковка" });
  await expect(parking).toBeVisible();
  const carousel = page.locator(".home-quick-carousel");
  const circles = carousel.locator(".home-quick-circle");
  await expect(circles).toHaveCount(6);
  expect(await circles.evaluateAll(items => items.every(item => {
    const box = item.getBoundingClientRect();
    const style = getComputedStyle(item);
    return box.width === 50 && box.height === 50 && style.backgroundColor !== "rgba(0, 0, 0, 0)";
  }))).toBe(true);
  if (page.viewportSize()!.width < 440) {
    expect(await carousel.evaluate(strip => {
      const edge = strip.getBoundingClientRect().right;
      return Array.from(strip.querySelectorAll(".home-quick-circle")).some(item => {
        const icon = item.getBoundingClientRect();
        return icon.left + 10 <= edge && edge < icon.right;
      });
    })).toBe(true);
    await carousel.getByRole("button").last().focus();
    await expect(circles.last()).toBeInViewport({ ratio: 1 });
  }
  expect(await parking.evaluate(async element => {
    await document.fonts.ready;
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  })).toBe(1);
});

test("a failed policy lookup stays visible until a successful retry, while license dates remain editable", async ({ page }) => {
  const path = await prepare(page, 749693000);
  await expect(await page.request.post(path + "/insurance-policies", { data: {
    kind: "osago", company: "Тест", policyNumber: "A-123", startDate: "2026-01-01", endDate: "2026-12-31",
    premiumKopecks: null, notes: "",
  } })).toBeOK();
  const passport = "**" + path + "/passport";
  await page.route(passport, route => route.fulfill({ status: 503 }));
  await page.goto("/");
  const card = page.locator('[data-document-expiry="osago"]');
  await expect(card).toContainText("Не удалось загрузить полисы", { timeout: 15000 });
  await page.locator('[data-document-expiry="license"]').click();
  await expect(page.getByLabel("Дата окончания")).toBeEditable();
  await page.keyboard.press("Escape");
  await page.locator("[data-documents]").click();
  const row = page.locator('[data-document-row="osago"]');
  await expect(row).toContainText("Не удалось загрузить полисы");
  await row.click();
  const detail = page.getByRole("dialog", { name: "ОСАГО" });
  await expect(detail.getByRole("alert")).toHaveText("Не удалось загрузить полисы");
  await expect(detail).not.toContainText("Срок не указан");
  await page.unroute(passport);
  await detail.getByRole("button", { name: "Повторить" }).click();
  await expect(detail).toContainText("A-123");
  await expect(detail).toContainText("31.12.2026");
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-document-row^="policy-"]')).toBeFocused();
});

test("first offline portfolio opening reports the paused query and resumes on reconnect", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 768, "Desktop sidebar");
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654331 } })).toBeOK();
  await expect(await page.request.post("/api/v1/cars", { data: { name: "Вторая машина" } })).toBeOK();
  await page.route("**/api/v1/garage/overview?*", async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.calendar.events = [{
      id: "service", title: "Замена фильтра", carName: "Вторая машина", carId: data.comparison.cars[0].carId,
      source: "maintenance", trigger: "date", date: data.calendar.until, amountKopecks: null,
    }];
    await route.fulfill({ response, json: data });
  });
  await page.goto("/");
  const summary = page.getByRole("button", { name: "Сводка гаража" });
  await expect(summary).toBeVisible();
  // Leave the lazy JS chunk available while pausing application queries.
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await summary.click();
  const portfolio = page.getByRole("main", { name: "Весь гараж" });
  await expect(portfolio.getByRole("heading", { name: "Весь гараж" })).toBeFocused();
  await expect(portfolio.getByRole("status")).toContainText("Подключитесь к интернету");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(portfolio.getByRole("heading", { name: "Расходы за месяц" })).toBeVisible();
  await expect(portfolio.getByRole("heading", { name: "Сравнение стоимости владения" })).toBeVisible();
  const calendar = portfolio.getByRole("group", { name: "Фильтр событий календаря" });
  await expect(portfolio.locator(".gp-calendar-list")).toContainText("Замена фильтра");
  for (const category of ["Шины", "Полисы"]) {
    await calendar.getByRole("button", { name: category, exact: true }).click();
    await expect(portfolio.getByRole("status").filter({ hasText: `В разделе «${category}» нет событий` })).toBeVisible();
    await calendar.getByRole("button", { name: "Все", exact: true }).click();
    await expect(portfolio.locator(".gp-calendar-list")).toContainText("Замена фильтра");
  }
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 680 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  expect(await portfolio.locator(".gp-header").evaluate(header =>
    Array.from(header.querySelectorAll("button")).every(button => button.getBoundingClientRect().right <=
      header.getBoundingClientRect().right + 1 && button.scrollWidth <= button.clientWidth + 1))).toBe(true);
  await page.evaluate(() => { document.documentElement.style.fontSize = "130%"; });
  for (const name of ["Фильтр событий календаря", "Как сравнивать машины"]) {
    const group = portfolio.getByRole("group", { name });
    await expect(group.getByRole("button")).toHaveCount(4);
    expect(await group.evaluate(element => element.scrollWidth <= element.clientWidth + 1 &&
      Array.from(element.querySelectorAll("button")).every(button => button.clientHeight >= 44 &&
        button.getBoundingClientRect().right <= innerWidth && button.scrollWidth <= button.clientWidth + 1))).toBe(true);
    await group.getByRole("button").last().click();
    await expect(group.getByRole("button").last()).toHaveAttribute("aria-pressed", "true");
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await page.setViewportSize(desktop);
  await page.keyboard.press("Escape");
  await expect(portfolio).toBeHidden();
  await expect(summary).toBeFocused();
});

test("settling a deferred parking payment keeps the new spot and timer without offering the paid item again", async ({ page }) => {
  const path = await prepare(page, 749691000);
  const previous = await page.request.post(path + "/parking", { data: { spotNote: "Станция", durationMinutes: 60 } });
  await expect(previous).toBeOK();
  const { id } = await previous.json();
  await page.goto("/");
  const actions = page.locator(".road-parking-actions");
  await actions.getByRole("button", { name: "Завершить", exact: true }).click();
  await actions.getByRole("button", { name: "Записать позже" }).click();
  await expect(actions).toHaveCount(0);
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator('[data-action="parking"]').click();
  const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
  const spot = parking.locator('[name="place"]');
  const timer = parking.getByRole("button", { name: "30 мин", exact: true });
  const deferred = parking.getByRole("button", { name: /^Расход за парковку/ });
  await spot.fill("Новый адрес");
  await timer.click();
  await deferred.click();
  await parking.locator('[name="cost"]').fill("275");
  const payment = page.waitForResponse("**/parking/" + id + "/expense");
  await parking.getByRole("button", { name: "Сохранить расход", exact: true }).click();
  const { session, expense } = await (await payment).json();
  expect(session).toMatchObject({ id, expenseId: expense.id });
  await expect(spot).toBeVisible();
  await expect(spot).toHaveValue("Новый адрес");
  await expect(timer).toHaveAttribute("aria-pressed", "true");
  await expect(deferred).toHaveCount(0);
  await parking.getByRole("button", { name: "Я припарковался" }).click();
  await expect(parking).toBeHidden();
  await page.reload();
  await page.locator(".road-parking").getByRole("button", { name: "Новый адрес" }).click();
  await expect(parking.locator('[name="cost"]')).toBeVisible();
  await expect(deferred).toHaveCount(0);
});

test("an active parking note survives cancelling Escape and Telegram Back", async ({ page }) => {
  await installTelegramBackButton(page);
  const path = await prepare(page, 749718000);
  await expect(await page.request.post(path + "/parking", { data: { spotNote: "У театра" } })).toBeOK();
  await page.goto("/");
  const open = page.locator(".road-parking-main");
  await open.click();
  const sheet = page.getByRole("dialog", { name: "Парковка", exact: true });
  await sheet.locator("details.parking-sheet > summary").click();
  await sheet.getByRole("button", { name: "Изменить место" }).click();
  const note = sheet.getByRole("textbox", { name: "Заметка" });
  await note.fill("У театра, ряд 5");
  for (const back of ["Escape", "Telegram"]) {
    if (back === "Escape") await page.keyboard.press("Escape");
    else await telegramBack(page);
    await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
    await expect(note).toBeFocused();
    await expect(note).toHaveValue("У театра, ряд 5");
  }
  await sheet.getByRole("button", { name: "Сохранить место" }).click();
  await expect(note).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(open).toContainText("У театра, ряд 5");
});

test("when another driver finishes first the saved trip remains reachable from the conflict", async ({ page }) => {
  const path = await prepare(page, 749721000);
  const started = await page.request.post(path + "/trips", {
    headers: { "Idempotency-Key": "finish-elsewhere" }, data: { name: "В Выборг", odometerKm: 84312 },
  });
  await expect(started).toBeOK();
  const { id } = await started.json();
  const finish = path + "/trips/" + id + "/finish";
  await page.goto("/");
  await page.locator(".road-trip").click();
  await page.locator('[data-action="end-trip"]').click();
  const form = page.getByRole("dialog", { name: "Завершить поездку" });
  await form.locator('[name="km"]').fill("84600");
  await expect(await page.request.post(finish, { data: { odometerKm: 84500 } })).toBeOK();
  const rejected = page.waitForResponse("**" + finish);
  await form.getByRole("button", { name: "Завершить поездку" }).click();
  expect((await rejected).status()).toBe(409);
  await expect(form.getByRole("alert")).toContainText("Поездка уже завершена");
  await expect(form).toContainText(/84\s?500/);
  await form.getByRole("button", { name: "Открыть поездку" }).click();
  const detail = page.getByRole("dialog", { name: "Прошлая поездка" });
  await expect(detail).toContainText(/84\s?312.*84\s?500/);
  await expect(detail).not.toContainText(/84\s?600/);
});

test("finishing a parking session protects the edited amount and trip selection", async ({ page }) => {
  const path = await prepare(page, 749695000);
  await expect(await page.request.post(path + "/trips", {
    headers: { "Idempotency-Key": "parking-trip" }, data: { name: "Казань", odometerKm: 84312 },
  })).toBeOK();
  await expect(await page.request.post(path + "/parking", { data: { spotNote: "У театра" } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator('[data-action="parking"]').click();
  const sheet = page.getByRole("dialog", { name: "Парковка", exact: true });
  const cost = sheet.locator('[name="cost"]');
  const inTrip = sheet.locator('[name="inTrip"]');
  const confirm = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await cost.fill("391");
  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(cost).toHaveValue("391");
  await cost.fill("");
  await inTrip.check();
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(inTrip).toBeChecked();
  await inTrip.uncheck();
  await expect(inTrip).not.toBeChecked();
  await inTrip.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(confirm).toHaveCount(0);
});

test("large text keeps place coordinates and the parking rate error reachable", async ({ page }) => {
  await prepare(page, 749697000);
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.locator(".road-places .auto-section-title").getByRole("button", { name: "Добавить место" }).click();
  const form = page.getByRole("dialog", { name: "Новое место" });
  await form.getByLabel("Название").fill("Площадь");
  const summary = form.locator(".saved-place-location summary");
  await summary.click();
  const latitude = form.getByLabel("Широта");
  const longitude = form.getByLabel("Долгота");
  await latitude.fill("999");
  await summary.click();
  await form.getByRole("button", { name: "Сохранить место" }).click();
  await expect(latitude).toBeFocused();
  await expect(latitude).toHaveAccessibleDescription(/широту/);
  await expect(form.getByRole("alert")).toBeInViewport();
  expect(await form.locator(".panel-body").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await latitude.fill("55");
  await form.getByRole("button", { name: "Сохранить место" }).click();
  await expect(longitude).toBeFocused();
  await expect(latitude).not.toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Не сохранять" }).click();
  await page.locator('[data-action="parking"]').click();
  await page.locator("#parking-start summary").click();
  const rate = page.locator('#parking-start [name="rate"]');
  await rate.fill("100000000");
  await rate.press("Enter");
  await expect(rate).toBeFocused();
  await expect(rate).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#parking-start").getByRole("alert")).toBeInViewport();
});

test("Telegram Back retains edited car and saved place fields until explicit discard", async ({ page }) => {
  await installTelegramBackButton(page);
  await prepare(page, 749685000);
  await page.goto("/");
  const confirm = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  const car = await openCarSettings(page);
  const model = car.getByLabel("Модель", { exact: true });
  await model.fill("BMW 540i");
  await telegramBack(page);
  await expect(confirm).toBeVisible();
  await telegramBack(page);
  await expect(confirm).toBeHidden();
  await expect(model).toHaveValue("BMW 540i");
  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Не сохранять" }).click();
  await expect(car).toBeHidden();
  const picker = page.getByRole("dialog", { name: "Автомобили", exact: true });
  await expect(picker.getByRole("button", { name: "Данные автомобиля" })).toBeFocused();
  await telegramBack(page);
  await expect(picker).toBeHidden();
  await page.locator(".more-road").click();
  await page.locator(".road-places .auto-section-title").getByRole("button", { name: "Добавить место" }).click();
  const place = page.getByRole("dialog", { name: "Новое место" });
  await place.getByLabel("Название").fill("У вокзала");
  await telegramBack(page);
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(place.getByLabel("Название")).toHaveValue("У вокзала");
  await place.getByLabel("Название").fill("");
  await telegramBack(page);
  await expect(place).toBeHidden();
  await expect(confirm).toHaveCount(0);
});

test("Telegram Back respects the active trip split and its confirmation", async ({ page }) => {
  await installTelegramBackButton(page);
  const path = await prepare(page, 749687000);
  await expect(await page.request.post(path + "/trips", {
    headers: { "Idempotency-Key": "split-back" }, data: { name: "Суздаль", odometerKm: 84312 },
  })).toBeOK();
  await expect(await page.request.post(path + "/expenses", { data: { category: "parking", amountKopecks: 10000 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  const open = page.getByRole("button", { name: "Общие расходы и переводы" });
  const split = page.getByRole("dialog", { name: "Общие расходы", exact: true });
  await open.click();
  await expect(split).toBeVisible();
  await telegramBack(page);
  await expect(split).toBeHidden();
  await open.click();
  await split.getByRole("button", { name: "Разделить расходы" }).click();
  const participant = split.getByRole("textbox", { name: "Участник 1", exact: true });
  await expect(participant).toBeVisible();
  await telegramBack(page);
  await expect(split).toBeHidden();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await open.click();
  await split.getByRole("button", { name: "Разделить расходы" }).click();
  await participant.fill("Миша");
  await telegramBack(page);
  const confirmation = page.getByRole("alertdialog", { name: "Выйти без сохранения расчёта?" });
  await expect(confirmation.getByRole("button", { name: "Отмена" })).toBeFocused();
  await telegramBack(page);
  await expect(confirmation).toBeHidden();
  await expect(participant).toHaveValue("Миша");
  await expect(participant).toBeFocused();
  await participant.fill("");
  await page.keyboard.press("Escape");
  await expect(split).toBeHidden();
  await expect(confirmation).toHaveCount(0);
});

test("Events use regional mileage and label both documents expiring today", async ({ page }) => {
  const path = await prepare(page, 749737000);
  await page.addInitScript(() => {
    localStorage.setItem("checkin.language", "en");
    localStorage.setItem("checkin.region.v1", JSON.stringify({ distance: "mi" }));
  });
  await expect(await page.request.post(path + "/maintenance", {
    data: { title: "Wipers", kind: "service", dueOdometerKm: 84350 },
  })).toBeOK();
  await page.route("**" + path + "/mobile-records", async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, licenseExpiry: "2026-12-12", osagoExpiry: "2026-12-12" } });
  });
  await page.goto("/");
  await page.locator(".events-trigger").click();
  const events = page.locator(".events-panel .notif-item");
  await expect(events.filter({ hasText: "Wipers" })).toContainText(/52,412\.7\smi/);
  for (const name of ["OSAGO", "Driver’s license"]) {
    await expect(events.filter({ hasText: name }).locator(".m")).toHaveText(/^Today · /);
  }
});

test("offline license edits stay visible and an interrupted read action restores the unread event", async ({ page, context }) => {
  const path = await prepare(page, 749689000);
  await page.goto("/");
  await page.locator('[data-document-expiry="license"]').click();
  const editor = page.getByRole("dialog", { name: "Водительские права" });
  const date = editor.getByLabel("Дата окончания");
  const save = editor.getByRole("button", { name: "Сохранить" });
  await date.fill("2026-12-18");
  await context.setOffline(true);
  await expect(editor).toContainText("Дата не сохранена");
  await expect(editor).not.toContainText("Срок не указан");
  await expect(save).toBeDisabled();
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(date).toHaveValue("2026-12-18");
  await context.setOffline(false);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(editor).toBeHidden();
  const events = page.locator(".events-trigger");
  await expect(events).toHaveAccessibleName(/Водительские права.*Непрочитанных/);
  await events.click();
  const panel = page.locator(".events-panel");
  const mark = panel.getByRole("button", { name: "Отметить все как прочитанные" });
  await mark.click();
  await expect(panel).toContainText("Отметки пока не сохранены");
  await expect(panel).not.toContainText("Все события прочитаны");
  await context.setOffline(true);
  await expect(panel.getByRole("alert")).toHaveText("Не удалось отметить события прочитанными");
  await expect(panel.locator(".notif-item:not(.read)")).toHaveCount(1);
  await context.setOffline(false);
  await expect(mark).toBeEnabled();
  const records = await (await page.request.get(path + "/mobile-records")).json();
  expect(records.licenseExpiry).toBe("2026-12-18");
  expect(records.readEvents ?? []).not.toContain("expiry:license:2026-12-18");
});
