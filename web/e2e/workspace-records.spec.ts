import type { Page } from "@playwright/test";
import { expect, expenseAmount, expenseSave, getActiveCar, installTelegramBackButton, openExpense, test } from "./garage.ts";

async function start(page: Page, user: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: user + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  await page.goto("/");
  await expect(page.locator(".auto-id")).toContainText("BMW 530i");
  return path;
}

test("первая запись: заметка с файлом, права и прочитанное событие переживают перезагрузку", async ({ page }) => {
  const path = await start(page, 749500000);
  await expect(page.getByRole("heading", { name: "Первая запись" })).toBeVisible();
  await page.locator(".tab-plus").click();
  const composer = page.getByRole("dialog", { name: "Новая запись" });
  await composer.getByRole("textbox", { name: "Текст записи" }).fill("Под капотом запасной предохранитель");
  const picker = page.waitForEvent("filechooser");
  await composer.getByRole("button", { name: "Прикрепить фото или PDF" }).click();
  await (await picker).setFiles("public/icons/icon-192.png");
  await expect(composer.getByRole("button", { name: "Убрать вложение" })).toBeVisible();
  await composer.getByRole("combobox", { name: "Выбрать категорию" }).selectOption("note");
  const review = page.getByRole("dialog", { name: "Проверка" });
  await expect(review.locator('select[name="kind"]')).toHaveValue("note");
  await review.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.locator(".home-notes")).toContainText("запасной предохранитель");
  await page.locator('[data-document-expiry="license"]').click();
  const expiry = page.getByRole("dialog", { name: "Водительские права" });
  await expiry.getByLabel("Дата окончания").fill("2026-12-18");
  await expiry.getByRole("button", { name: "Сохранить" }).click();
  const events = page.locator(".events-trigger");
  await expect(events).toHaveAccessibleName(/Водительские права.*Непрочитанных/);
  await events.click();
  const marked = page.waitForResponse(r => r.url().endsWith("/events/read") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Прочитать все" }).click();
  expect((await marked).ok()).toBe(true);
  await page.reload();
  await expect(events).toHaveAccessibleName(/Нет новых событий/);
  await page.getByRole("button", { name: /запасной предохранитель/ }).click();
  const attachment = page.getByRole("dialog", { name: "Заметка" }).locator("img");
  await expect(attachment).toBeVisible();
  await attachment.evaluate((img: HTMLImageElement) => img.decode());
  const records = await (await page.request.get(path + "/mobile-records")).json();
  expect(records.notes).toHaveLength(1);
  expect(records.licenseExpiry).toBe("2026-12-18");
  expect(records.readEvents).toContain("expiry:license:2026-12-18");
});

test("карта узлов без OBD, разовая задача и выполненная работа без повторного платежа", async ({ page }) => {
  await start(page, 749510000);
  await page.getByRole("button", { name: /Открыть узлы автомобиля.*BMW 530i/ }).click();
  const diagram = page.getByRole("group", { name: "Карта узлов BMW" });
  await expect(diagram).toBeInViewport();
  await expect(diagram.getByRole("button")).toHaveCount(8);
  if (page.viewportSize()!.width < 768) {
    const heading = page.getByRole("heading", { level: 1, name: "BMW 530i" });
    await expect(heading).toBeVisible();
    const title = (await heading.boundingBox())!;
    const mileage = (await page.locator(".hero-odometer").boundingBox())!;
    expect(Math.abs(title.y + title.height / 2 - mileage.y - mileage.height / 2)).toBeLessThan(2);
    const rows = await diagram.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    for (let i = 2; i < rows.length; i++) expect(rows[i].top - rows[i - 2].bottom).toBeGreaterThanOrEqual(8);
  }
  await expect(page.getByRole("button", { name: "Карта", exact: true })).toHaveAttribute("aria-pressed", "true");
  const electrical = diagram.getByRole("button", { name: "Электрика" });
  await electrical.click();
  await expect(electrical).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Рентген", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await page.getByRole("tab", { name: "Диагностика" }).click();
  await expect(page.getByText(/Нет данных с автомобиля/)).toBeVisible();
  await page.locator("[data-service-pencil]").click();
  await page.getByRole("button", { name: "Добавить задачу", exact: true }).click();
  await page.locator('[name="taskName"]').fill("Проверить отопитель");
  await page.getByRole("button", { name: "Добавить в план" }).click();
  await page.getByRole("button", { name: /Проверить отопитель/ }).click();
  await page.locator('select[name="payment"]').selectOption("none");
  await page.getByRole("button", { name: "Записать выполнение" }).click();
  await expect(page.getByRole("tabpanel", { name: "История", exact: true })).toContainText("Проверить отопитель");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(page.getByText("В этом месяце пока нет расходов")).toBeVisible();
});

test("последний замер показывает только присланные датчики, включая нулевой уровень топлива", async ({ page }) => {
  const path = await start(page, 749550000);
  const sample = page.locator(".home-telemetry");
  await expect(await page.request.post(path + "/telemetry", {
    data: { source: "obd2", batteryV: 12.6, observedAt: "2026-12-12T09:20:00Z" },
  })).toBeOK();
  await page.reload();
  await expect(sample).toContainText(/АКБ\s*12,6\s*В.*OBD2/);
  await expect(sample).not.toContainText("Топливо");
  await sample.click();
  const viewer = page.getByRole("dialog", { name: "BMW 530i" });
  await expect(viewer.locator("[data-viewer-info]")).toContainText(/12,6\s*В/);
  await viewer.getByRole("button", { name: "Закрыть" }).click();
  await expect(await page.request.post(path + "/telemetry", {
    data: { source: "wican", fuelPct: 0, dtcCodes: ["P0171"], observedAt: "2026-12-12T10:20:00Z" },
  })).toBeOK();
  await page.reload();
  await expect(sample).toContainText(/Топливо\s*0%.*P0171.*WiCAN/);
  await expect(sample).not.toContainText("АКБ");
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await page.getByRole("tab", { name: "Диагностика" }).click();
  await expect(page.locator(".service-obd dd")).toHaveText(["0%", "P0171"]);
});

test("одновременные парковка и поездка: включить расход, завершить маршрут, сохранить историю", async ({ page }) => {
  await start(page, 749520000);
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator("[data-trip-new]").click();
  await page.locator('[name="route"]').fill("Казань — Самара");
  await page.locator('[name="budget"]').fill("6000");
  await page.getByRole("dialog").getByRole("button", { name: "Начать поездку" }).click();
  await expect(page.getByText("Текущая поездка", { exact: true })).toBeVisible();
  await page.locator('[data-action="parking"]').click();
  const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
  await parking.locator('[name="place"]').fill("У вокзала");
  await parking.locator('[name="minutes"]').fill("60");
  await parking.getByRole("button", { name: "Я припарковался" }).click();
  await expect(parking).toBeHidden();
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await expect(page.locator(".road-now")).toContainText("Казань — Самара");
  await page.locator(".road-now").getByRole("button", { name: /У вокзала/ }).click();
  await parking.locator('[name="cost"]').fill("275");
  await parking.locator('[name="inTrip"]').check();
  await parking.getByRole("button", { name: "Завершить и записать расход" }).click();
  await expect(page.locator(".road-parking")).toHaveCount(0);
  await page.locator(".road-trip").click();
  await expect(page.getByRole("region", { name: "Расходы в поездке" })).toContainText(/275\s*₽/);
  await page.locator('[data-action="end-trip"]').click();
  await page.locator('[name="km"]').fill("84600");
  await page.getByRole("dialog").getByRole("button", { name: "Завершить поездку" }).click();
  const history = page.getByRole("region", { name: "Прошлые поездки" });
  const route = history.getByText("Казань — Самара", { exact: true });
  await expect(route).toBeVisible();
  const title = (await route.boundingBox())!;
  const subtitle = (await history.getByText(/288\s*км/).boundingBox())!;
  expect(subtitle.y).toBeGreaterThanOrEqual(title.y + title.height);
  await page.reload();
  await expect(page.locator(".auto-mileage")).toContainText(/84\s600/);
  await expect(page.locator(".road-now")).toHaveCount(0);
});

test("расход можно отнести к прошлой поездке, перенести в текущую и исключить", async ({ page }) => {
  const path = await start(page, 749560000);
  const begin = async (name: string, odometerKm: number) => {
    const result = await page.request.post(path + "/trips", { headers: { "Idempotency-Key": "drive-" + odometerKm },
      data: { name, odometerKm, budgetKopecks: 100000 } });
    await expect(result).toBeOK();
    return (await result.json()).id as number;
  };
  const past = await begin("Калуга", 84312);
  await expect(await page.request.post(path + "/trips/" + past + "/finish", { data: { odometerKm: 84500 } })).toBeOK();
  const current = await begin("Тверь", 84500);
  await page.reload();
  const form = await openExpense(page);
  await form.getByRole("button", { name: "Мойка", exact: true }).click();
  const trip = page.getByRole("combobox", { name: "Поездка", exact: true });
  await expect(trip).toHaveValue("0");
  await expect(trip.locator("option")).toHaveText(["Без поездки", "Тверь · активная", /Калуга · .+\d{4}/]);
  await trip.selectOption(String(past));
  await expenseAmount(page).fill("515");
  await expenseSave(page).click();
  await expect(form).toBeHidden();
  const totals = async () => {
    const result = await page.request.get(path + "/trips");
    await expect(result).toBeOK();
    return (await result.json()).items.map((entry: { totalKopecks: number }) => entry.totalKopecks);
  };
  expect(await totals()).toEqual([0, 51500]);
  await page.getByRole("button", { name: "Журнал операций" }).click();
  const row = page.getByRole("region", { name: "Список операций" }).getByRole("button", { name: /Мойка/ });
  for (const [before, after, label, expected] of [[past, current, "Калуга", [51500, 0]], [current, 0, "Тверь", [0, 0]]] as const) {
    await row.click();
    const detail = page.getByRole("dialog");
    await expect(detail.getByRole("button", { name: "Поездка · " + label })).toBeVisible();
    await detail.getByRole("button", { name: "Изменить расход" }).click();
    await expect(trip).toHaveValue(String(before));
    await trip.selectOption(String(after));
    await expenseSave(page).click();
    await expect(detail).toBeHidden();
    expect(await totals()).toEqual(expected);
  }
  await row.click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Изменить расход" })).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Поездка ·/ })).toHaveCount(0);
});

test.describe("mobile parking payment date", () => {
  test.use({ timezoneId: "Asia/Kamchatka" });

  test("an active parking expense uses the device's date across midnight and retry", async ({ page }) => {
    const path = await start(page, 749545000);
    await page.clock.setFixedTime(new Date("2026-12-11T15:30:00Z"));
    const sessionResponse = await page.request.post(path + "/parking", {
      data: { spotNote: "У вокзала", durationMinutes: 60 },
    });
    await expect(sessionResponse).toBeOK();
    const { id } = await sessionResponse.json();
    await page.reload();
    await page.locator(".road-parking").filter({ hasText: "У вокзала" }).click();
    const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
    await parking.locator('[name="cost"]').fill("275");
    const attempts: { date: string; key: string | undefined }[] = [];
    const endpoint = "**/parking/" + id + "/expense";
    await page.route(endpoint, async route => {
      const request = route.request();
      attempts.push({ date: request.postDataJSON().date, key: request.headers()["idempotency-key"] });
      if (attempts.length === 1) await route.abort();
      else await route.continue();
    });

    const save = parking.getByRole("button", { name: "Завершить и записать расход" });
    await save.click();
    await expect(parking.getByRole("alert")).toContainText("Нет связи с сервером");
    await page.clock.setFixedTime(new Date("2026-12-12T15:30:00Z"));
    const payment = page.waitForResponse(endpoint);
    await save.click();
    const response = await payment;
    expect(response.ok()).toBe(true);
    expect((await response.json()).expense.date).toBe("2026-12-12");
    expect(attempts).toEqual([
      { date: "2026-12-12", key: expect.any(String) },
      { date: "2026-12-12", key: attempts[0]?.key },
    ]);
    await expect(parking).toBeHidden();
  });
});

test("после перезагрузки оплата прошлой парковки не завершает новую", async ({ page }) => {
  const path = await start(page, 749540000);
  const begin = async (spotNote: string) => {
    const response = await page.request.post(path + "/parking", { data: { spotNote, durationMinutes: 60 } });
    await expect(response).toBeOK();
    await page.reload();
    await page.locator(".road-parking").filter({ hasText: spotNote }).click();
    return response.json();
  };
  const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
  const previous = await begin("Станция");
  await parking.locator("details.parking-sheet > summary").click();
  await parking.getByRole("button", { name: "Завершить и указать расход позже" }).click();
  await expect(parking.getByText("Парковка завершена — записать в расходы?")).toBeVisible();
  await parking.getByRole("button", { name: "Закрыть" }).click();
  await begin("Новый адрес");
  const postponed = parking.getByRole("button", { name: /^Расход за парковку/ });
  await postponed.click();
  await parking.locator('[name="cost"]').fill("275");
  const payment = page.waitForResponse("**/parking/" + previous.id + "/expense");
  await parking.getByRole("button", { name: "Сохранить расход", exact: true }).click();
  const { expense, session } = await (await payment).json();
  expect(expense).toMatchObject({ amountKopecks: 27500, category: "parking" });
  expect(session).toMatchObject({ id: previous.id, expenseId: expense.id });
  await expect(parking).toBeHidden();
  await page.reload();
  await page.locator(".road-parking").filter({ hasText: "Новый адрес" }).click();
  await expect(parking.locator('[name="cost"]')).toBeVisible();
  await expect(postponed).toHaveCount(0);
});

test("Mini App: системные отступы, тема, ввод и возврат в журнал без потери поиска", async ({ page }) => {
  await installTelegramBackButton(page);
  await page.addInitScript(() => {
    const tg = window.Telegram!.WebApp!;
    tg.safeAreaInset = { top: 22, bottom: 24 };
    tg.contentSafeAreaInset = { top: 20, bottom: 6 };
    tg.setHeaderColor = color => document.documentElement.dataset.telegramHeader = color;
    tg.setBottomBarColor = color => document.documentElement.dataset.telegramBottom = color;
    tg.setBackgroundColor = color => document.documentElement.dataset.telegramBackground = color;
    localStorage.setItem("checkin_theme_pref", "system");
  });
  await start(page, 749530000);
  await expect(page.locator(".app-viewport")).toHaveAttribute("data-layout", "compact");
  await expect(page.locator("html")).toHaveAttribute("data-telegram-bottom", "#000000");
  await expect(page.locator("html")).toHaveAttribute("data-telegram-header", "#000000");
  await expect(page.locator("html")).toHaveAttribute("data-telegram-background", "#000000");
  expect((await page.locator(".events-trigger").boundingBox())!.y).toBeGreaterThanOrEqual(42);
  const dock = (await page.locator(".tabbar").boundingBox())!;
  expect(dock.y + dock.height).toBeLessThanOrEqual(page.viewportSize()!.height - 30);
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  const search = page.getByRole("searchbox", { name: "Поиск по операциям" });
  await search.fill("паркинг");
  await page.locator(".tab-plus").click();
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toBeVisible();
  const back = () => page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await back();
  await expect(search).toHaveValue("паркинг");
  await back();
  await expect(page.getByRole("button", { name: "Журнал операций" })).toBeVisible();
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await expect(search).toHaveValue("паркинг");
});
