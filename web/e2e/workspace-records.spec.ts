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
  await page.getByRole("button", { name: "Создать запись", exact: true }).click();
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
  if (page.viewportSize()!.width < 768) {
    const search = page.getByRole("button", { name: "Поиск по приложению" });
    expect((await events.boundingBox())!.y).toBeCloseTo((await search.boundingBox())!.y, 0);
    await expect(page.locator(".event-banner")).toContainText("Водительские права");
    await expect(page.locator(".event-banner")).toBeHidden({ timeout: 6000 });
  }
  await events.click();
  const markAll = page.getByRole("button", { name: "Отметить все как прочитанные" });
  await markAll.click();
  await expect(page.locator(".events-trigger-count")).toHaveCount(0);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(page.locator(".events-trigger-count")).toContainText("1");
  await expect(page.locator(".events-panel .notif-item:not(.read)")).toHaveCount(1);
  const marked = page.waitForResponse(r => r.url().endsWith("/events/read") && r.request().method() === "POST");
  await markAll.click();
  await page.locator(".events-panel .panel-close").click();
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

test("events report a partial check and retry failed sources without reloading the garage", async ({ page }) => {
  const path = await start(page, 749558000);
  let available = false;
  await page.route("**" + path + "/warranties", route => available ? route.continue()
    : route.fulfill({ status: 400, json: { error: { code: "validation_error", message: "Unavailable" } } }));
  await page.reload();
  const trigger = page.locator(".events-trigger");
  await expect(trigger).toHaveAccessibleName(/Не удалось проверить все события/);
  await trigger.click();
  const panel = page.locator(".events-panel");
  await expect(panel).toContainText("Не удалось проверить все события");
  await expect(panel).not.toContainText(/Нет новых событий|Все события прочитаны/);
  available = true;
  await panel.getByRole("button", { name: "Повторить" }).click();
  await expect(panel).toContainText("Нет новых событий");
});

test("garage event swipe keeps the badge, reload stays quiet and tapping a new date opens the document", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768);
  await start(page, 749501000);
  const banner = page.locator(".event-banner");
  const bell = page.locator(".events-trigger");
  const editor = page.getByRole("dialog", { name: "Водительские права" });
  async function changeExpiry(date: string) {
    await page.locator('[data-document-expiry="license"]').click();
    await editor.getByLabel("Дата окончания").fill(date);
    await editor.getByRole("button", { name: "Сохранить" }).click();
    await expect(editor).toBeHidden();
    await expect(banner).toBeVisible();
  }
  await changeExpiry("2026-12-18");
  const box = (await banner.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 30, box.y + 5, { steps: 4 });
  await page.mouse.up();
  await expect(banner).toBeHidden();
  await expect(editor).toBeHidden();
  await page.reload();
  await expect(bell).toHaveAccessibleName(/Водительские права.*Непрочитанных/);
  await expect(banner).toHaveCount(0);
  await changeExpiry("2026-12-19");
  await banner.click();
  await expect(editor.getByLabel("Дата окончания")).toHaveValue("2026-12-19");
  await expect(page.locator(".app-canvas")).toHaveJSProperty("inert", true);
  await editor.getByRole("button", { name: "Закрыть" }).click();
  await expect(editor).toBeHidden();
  await expect(bell).toHaveAccessibleName(/Нет новых событий/);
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
  await expect(page.getByText(/подключить адаптер в приложении для диагностики/)).toContainText("Телеметрия OBD");
  await expect(page.getByRole("button", { name: "Добавить замечание", exact: true })).toBeEnabled();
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

test("backdated work keeps its own mileage and the original linked payment", async ({ page }) => {
  const path = await start(page, 749553000);
  const read = async (suffix: string) => (await page.request.get(path + suffix)).json();
  const { odometerUpdatedAt } = await read("");
  const day = (offset: number) => new Date(Date.parse(odometerUpdatedAt) + offset * 86_400_000).toISOString().slice(0, 10);
  const payment = await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 87000, date: day(-3), comment: "Фильтр" },
  });
  await expect(payment).toBeOK();
  const { id } = await payment.json();
  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Фильтр", dueDate: day(30) },
  })).toBeOK();
  await page.clock.setFixedTime(new Date(day(0) + "T12:00:00Z"));
  await page.reload();
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  const openWork = async () => {
    await page.getByRole("tab", { name: "План", exact: true }).click();
    await page.locator("[data-service-pencil]").click();
    await page.locator("[data-action=add-service]").click();
  };
  const form = page.locator(".mobile-service-sheet");
  const date = form.locator("[name=doneDate]");
  const reading = form.locator("[name=odometerKm]");
  const submit = form.getByRole("button", { name: "Сохранить работу" });
  const history = page.getByRole("tabpanel", { name: "История", exact: true });
  await openWork();
  await expect(submit).toBeDisabled();
  await expect(date).toHaveValue(day(0));
  await expect(reading).toHaveValue(/84\s312/);
  await date.fill(day(-1));
  await expect(reading).toHaveValue("");
  await reading.fill("83210");
  await form.locator("[name=workName]").fill("Ремонт");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(history).toContainText(/Вчера.*83\s210/);
  await page.clock.setFixedTime(new Date(day(2) + "T12:00:00Z"));
  await openWork();
  await form.locator("[name=taskIndex]").selectOption({ label: "Фильтр" });
  await form.locator("[name=payment]").selectOption("existing");
  await form.locator("[name=existing]").selectOption(String(id));
  await date.fill(day(1));
  await reading.fill("83111");
  await expect(reading).toHaveAttribute("aria-invalid", "true");
  await expect(submit).toBeDisabled();
  await date.fill(day(-2));
  await submit.click();
  await expect(history).toContainText(/83\s111/);
  expect((await read("/service-logs")).items).toMatchObject([
    { title: "Ремонт", doneDate: day(-1), odometerKm: 83210 },
    { title: "Фильтр", doneDate: day(-2), odometerKm: 83111, expenseId: id },
  ]);
  expect((await read("/expenses?month=" + day(-3).slice(0, 7))).items).toMatchObject([
    { id, date: day(-3), amountKopecks: 87000 },
  ]);
  expect(await read("")).toMatchObject({ odometerKm: 84312, odometerUpdatedAt });
});

test("manual work descriptions survive changing the selected task and saving to history", async ({ page }) => {
  const path = await start(page, 749552000);
  for (const title of ["Фильтр", "Свечи"]) {
    await expect(await page.request.post(path + "/maintenance", {
      data: { kind: "service", title, dueDate: "2027-03-10" },
    })).toBeOK();
  }
  await page.reload();
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await page.locator("[data-service-pencil]").click();
  await page.getByRole("button", { name: "Записать работу", exact: true }).click();
  const tasks = page.locator('select[name="taskIndex"]');
  const work = page.locator('input[name="workName"]');
  const save = page.getByRole("button", { name: "Сохранить работу" });
  await work.fill("   ");
  await expect(save).toBeDisabled();
  await tasks.selectOption({ label: "Фильтр" });
  await expect(work).toHaveValue("Фильтр");
  await expect(save).toBeEnabled();
  await tasks.selectOption({ label: "Свечи" });
  await expect(work).toHaveValue("Свечи");
  await work.clear();
  await expect(save).toBeDisabled();
  await work.fill("Установили комплект");
  await tasks.selectOption({ label: "Фильтр" });
  await expect(work).toHaveValue("Установили комплект");
  await save.click();
  const history = page.getByRole("tabpanel", { name: "История", exact: true });
  await expect(history.locator(".service-work-description")).toHaveText("Установили комплект");
  await history.getByRole("button", { name: /Фильтр/ }).click();
  await expect(page.locator(".compose-details")).toHaveText("Установили комплект");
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
  await page.route("**" + path + "/telemetry/latest", route => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }), { times: 1 });
  await sample.click();
  const viewer = page.getByRole("dialog", { name: "BMW 530i" });
  await expect(viewer).toContainText("Показан сохранённый замер");
  await expect(viewer.locator("[data-viewer-info]")).toContainText(/12,6\s*В/);
  await viewer.getByRole("button", { name: "Повторить" }).click();
  await expect(viewer).not.toContainText("Показан сохранённый замер");
  await expect(viewer.locator("[data-viewer-info]")).toContainText(/12,6\s*В/);
  await viewer.getByRole("button", { name: "Закрыть" }).click();
  await expect(await page.request.post(path + "/telemetry", {
    data: { source: "wican", fuelPct: 0, dtcCodes: ["P0171"], observedAt: "2026-12-12T10:20:00Z" },
  })).toBeOK();
  await page.reload();
  await expect(sample).toContainText(/Топливо\s*0%.*Коды ошибок\s*P0171.*WiCAN/);
  await expect(sample).not.toContainText("АКБ");
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await page.getByRole("tab", { name: "Диагностика" }).click();
  await expect(page.locator(".service-obd dd")).toHaveText(["0%", "P0171"]);
});

test("одновременные парковка и поездка: включить расход, завершить маршрут, сохранить историю", async ({ page }) => {
  await start(page, 749520000);
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await expect(page.getByRole("region", { name: "Прошлые поездки" })).toHaveCount(0);
  await page.locator("[data-trip-new]").click();
  await page.locator('[name="route"]').fill("Казань — Самара");
  await page.locator('[name="budget"]').fill("6000");
  await page.getByRole("dialog").getByRole("button", { name: "Начать поездку" }).click();
  await expect(page.getByText("Текущая поездка", { exact: true })).toBeVisible();
  await page.locator('[data-action="parking"]').click();
  const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
  await parking.locator('[name="place"]').fill("У вокзала");
  const preview = parking.locator(".parking-preview time");
  await expect(preview).toHaveCount(0);
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  const halfHour = parking.getByRole("button", { name: "30 мин", exact: true });
  await halfHour.click();
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(parking.locator('[name="place"]')).toHaveValue("У вокзала");
  await expect(halfHour).toHaveAttribute("aria-pressed", "true");
  for (const minutes of [15, 30, 60]) {
    await parking.getByRole("button", { name: `${minutes} мин`, exact: true }).click();
    await expect(parking.locator('[name="minutes"]')).toHaveCount(0);
    await expect(parking.getByRole("button", { name: `${minutes} мин`, exact: true })).toHaveAttribute("aria-pressed", "true");
    const end = new Date(Date.parse("2026-12-12T12:00:00Z") + minutes * 60_000);
    await expect(preview).toHaveAttribute("datetime", end.toISOString());
  }
  await parking.getByRole("button", { name: "Без таймера", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await parking.getByRole("button", { name: "Другое время" }).click();
  await parking.locator('[name="minutes"]').fill("45");
  await expect(preview).toHaveAttribute("datetime", "2026-12-12T12:45:00.000Z");
  await parking.getByRole("button", { name: "60 мин", exact: true }).click();
  await expect(parking.locator('[name="minutes"]')).toHaveCount(0);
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
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(page.locator('[name="km"]')).toHaveValue(/84\s?600/);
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
  const detail = page.getByRole("dialog").or(page.getByRole("complementary", { name: "Детали операции" }));
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  for (const [before, after, label, expected] of [[past, current, "Калуга", [51500, 0]], [current, 0, "Тверь", [0, 0]]] as const) {
    await row.click();
    await expect(detail.getByRole("button", { name: "Поездка · " + label })).toBeVisible();
    await detail.getByRole("button", { name: "Изменить расход" }).click();
    await expect(edit).toBeVisible();
    await expect(trip).toHaveValue(String(before));
    await trip.selectOption(String(after));
    await expenseSave(page).click();
    await expect(edit).toBeHidden();
    expect(await totals()).toEqual(expected);
  }
  await row.click();
  await expect(detail.getByRole("button", { name: "Изменить расход" })).toBeVisible();
  await expect(detail.getByRole("button", { name: /^Поездка ·/ })).toHaveCount(0);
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
    await page.locator(".road-parking").getByRole("button", { name: "У вокзала" }).click();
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

test("quick parking finish can defer an unpaid session and recover it after reload", async ({ page }) => {
  const path = await start(page, 749543000);
  await expect(await page.request.post(path + "/parking", { data: { spotNote: "Станция", durationMinutes: 60 } })).toBeOK();
  await page.reload();
  const actions = page.locator(".road-parking-actions");
  await actions.getByRole("button", { name: "Завершить", exact: true }).click();
  await expect(actions.getByRole("button", { name: "Записать расход", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Завершить без расхода" })).toBeVisible();
  await actions.getByRole("button", { name: "Записать позже" }).click();
  await expect(page.locator(".road-parking")).toHaveCount(0);
  await page.reload();
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator('[data-action="parking"]').click();
  const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
  await parking.getByRole("button", { name: /^Расход за парковку/ }).click();
  await expect(parking.getByRole("button", { name: "Сохранить расход", exact: true })).toBeVisible();
});

test("после перезагрузки оплата прошлой парковки не завершает новую", async ({ page }) => {
  const path = await start(page, 749540000);
  const begin = async (spotNote: string) => {
    const response = await page.request.post(path + "/parking", { data: { spotNote, durationMinutes: 60 } });
    await expect(response).toBeOK();
    await page.reload();
    await page.locator(".road-parking").getByRole("button", { name: spotNote }).click();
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
  await page.locator(".road-parking").getByRole("button", { name: "Новый адрес" }).click();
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

test("starting a trip without a budget does not use the example as a limit", async ({ page }) => {
  const path = await start(page, 749595000);
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator("[data-trip-new]").click();
  const form = page.locator("[data-trip-form]");
  await form.locator('[name="route"]').fill("Казань — Самара");
  await expect(form.locator(".trip-odometer-label")).toContainText("BMW 530i");
  await expect(form.locator('[name="budget"]')).toHaveValue("");
  const started = page.waitForResponse(response => response.url().endsWith(path + "/trips") && response.request().method() === "POST");
  await form.getByRole("button", { name: "Начать поездку" }).click();
  const response = await started;
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ budgetKopecks: null, startOdometerKm: 84312 });
});

test("More keeps the route visible when parking expires and resets after both sessions finish", async ({ page }) => {
  const path = await start(page, 749597000);
  const trip = await page.request.post(path + "/trips", {
    headers: { "Idempotency-Key": "more-road-84312" },
    data: { name: "Казань — Самара", odometerKm: 84312 },
  });
  await expect(trip).toBeOK();
  const parking = await page.request.post(path + "/parking", { data: { durationMinutes: 30, spotNote: "У вокзала" } });
  await expect(parking).toBeOK();
  const { id, expiresAt } = await parking.json();
  const card = page.locator(".more-road");
  async function openMore() {
    await page.goto("/");
    await page.getByRole("tab", { name: "Ещё" }).click();
  }
  await page.clock.setFixedTime(new Date(Date.parse(expiresAt) - 1_458_000));
  await openMore();
  await expect(card).toContainText("Казань — Самара");
  await expect(card).toContainText("Ещё 24 мин 18 с");
  await page.clock.setFixedTime(new Date(Date.parse(expiresAt) - 59_000));
  await expect(card.locator("[data-parking-clock]")).toHaveText("Ещё 59 с");
  const edge = (await card.boundingBox())!;
  const arrow = (await card.locator(".ic:last-child").boundingBox())!;
  expect(Math.abs(arrow.y + arrow.height / 2 - edge.y - edge.height / 2)).toBeLessThan(1);
  await page.clock.setFixedTime(new Date(expiresAt));
  await expect(card).toContainText("Время вышло");
  await expect(card).toContainText("Казань — Самара");
  await expect(await page.request.post(path + "/parking/" + id + "/finish")).toBeOK();
  await openMore();
  await expect(card).toContainText("Казань — Самара");
  await expect(card.locator("[data-parking-clock]")).toHaveCount(0);
  await expect(await page.request.post(path + "/trips/" + (await trip.json()).id + "/finish", {
    data: { odometerKm: 84313 },
  })).toBeOK();
  await openMore();
  await expect(card).toContainText("Парковка и поездки");
});

test("document expiry reports an unavailable read and opens a distinct clear confirmation", async ({ page }) => {
  const path = await start(page, 749572000);
  let unavailable = true;
  await page.route("**" + path + "/mobile-records", async route => {
    if (unavailable) return route.fulfill({ status: 400, json: { error: { code: "validation_error", message: "Fixture unavailable" } } });
    const response = await route.fetch();
    const records = await response.json();
    return route.fulfill({ response, json: { ...records, licenseExpiry: "2028-12-18" } });
  });
  await page.reload();
  await page.locator('[data-document-expiry="license"]').click();
  const expiry = page.getByRole("dialog", { name: "Водительские права" });
  await expect(expiry.getByRole("alert")).toContainText("Не удалось загрузить сроки действия.");
  await expect(expiry).not.toContainText("Срок не указан");
  unavailable = false;
  await expiry.getByRole("button", { name: "Повторить" }).click();
  await expect(expiry.getByLabel("Дата окончания")).toHaveValue("2028-12-18");
  await expiry.getByRole("button", { name: "Очистить срок" }).click();
  const confirmation = page.getByRole("alertdialog", { name: /Удалить срок действия документа.*Водительские права/ });
  await expect(confirmation.getByRole("button", { name: "Оставить срок" })).toBeFocused();
  await confirmation.getByRole("button", { name: "Оставить срок" }).click();
  await expect(expiry.getByLabel("Дата окончания")).toHaveValue("2028-12-18");
});
