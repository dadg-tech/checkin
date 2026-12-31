import type { Page } from "@playwright/test";
import { expect, getActiveCar, openSearch, test } from "./garage.ts";

async function loginCar(
  page: Page,
  telegramId: number,
  setup?: { name: string; odometerKm?: number; currency?: string },
) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const active = await getActiveCar(page.request);
  if (setup) {
    await expect(
      await page.request.put(`${active.path}/onboarding`, {
        data: {
          name: setup.name,
          ...(setup.odometerKm ? { odometerKm: setup.odometerKm } : {}),
          ...(setup.currency ? { currency: setup.currency } : {}),
        },
      }),
    ).toBeOK();
  }
  return active;
}

test("compact garage shows one record action and keeps keyboard focus when scrolling back", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact navigation only");
  await loginCar(page, 749872000 + page.viewportSize()!.width);
  await page.goto("/");
  const create = page.getByRole("button", { name: "Создать запись", exact: true });
  const pencil = page.locator(".tabbar .tab-plus");
  await expect(create).toBeInViewport();
  await expect(pencil).toBeHidden();
  await expect(page.getByRole("button", { name: "Новая запись", exact: true })).toHaveCount(0);
  await page.locator("#tab-expenses").click();
  await expect(pencil).toBeVisible();
  await expect(pencil).toHaveAccessibleName("Новый расход");
  await page.locator("#tab-overview").click();
  await expect(pencil).toBeHidden();

  await page.getByRole("button", { name: "Помогите начать" }).click();
  await expect(page.locator('[data-activation-goal="resale"]')).toBeVisible();
  const scroll = page.locator(".mobile-scroll");
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(create).not.toBeInViewport();
  await expect(pencil).toBeVisible();
  await pencil.focus();
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await expect(create).toBeFocused();
  await expect(pencil).toBeHidden();
});

test("goal selection, skip, resume after expense and reload, and vehicle isolation", async ({ page }) => {
  const first = await loginCar(page, 987654321, { name: "Skoda Octavia", odometerKm: 42000 });
  const created = await page.request.post("/api/v1/cars", {
    data: { name: "VW Polo" },
  });
  await expect(created).toBeOK();
  const second = (await created.json()).car as { id: number };

  const onboardingEvents: Array<{ step?: string; outcome?: string; detail?: string }> = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/v1/onboarding/events")) {
      onboardingEvents.push(req.postDataJSON());
    }
  });

  await page.goto(`/?car=${first.car.id}`);
  await expect(page.locator(".auto-id")).toContainText("Skoda Octavia");

  await expect(page.locator("[data-activation-goal]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Создать запись", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "Помогите начать" }).click();
  for (const goal of ["expenses", "service", "estimates", "import", "resale"]) {
    await expect(page.locator(`[data-activation-goal="${goal}"]`)).toBeVisible();
  }

  // Ask about unknown history after the service goal is selected.
  await expect(page.getByLabel("Не помню прошлую историю обслуживания")).toHaveCount(0);
  await page.locator('[data-activation-goal="service"]').click();
  await page.getByLabel("Не помню прошлую историю обслуживания").check();
  await expect(page.getByRole("button", { name: "Начать план с сегодня" })).toBeVisible();
  const goalActions = page.locator(".goal-activation-head-actions").getByRole("button");
  const changeBounds = await goalActions.nth(0).boundingBox();
  const skipBounds = await goalActions.nth(1).boundingBox();
  expect(changeBounds!.x + changeBounds!.width).toBeLessThanOrEqual(skipBounds!.x);
  expect(onboardingEvents.filter((e) => e.outcome === "action_selected")).toHaveLength(0);

  await page.reload();
  await expect(page.getByRole("button", { name: "Начать план с сегодня" })).toBeVisible();
  await expect(page.getByLabel("Не помню прошлую историю обслуживания")).toBeChecked();

  await page.getByRole("tab", { name: "Ещё" }).click();
  await expect(page.locator('[data-action="choose-goal"]')).toHaveCount(0);
  await openSearch(page);
  const search = page.getByRole("dialog", { name: "Поиск по приложению" });
  await search.getByRole("combobox").fill("Цель");
  await search.getByRole("option", { name: "Выбрать цель", exact: true }).click();
  const goalSheet = page.getByRole("dialog", { name: "Выбрать цель", exact: true });
  await expect(goalSheet.getByRole("button", { name: "Начать план с сегодня" })).toBeVisible();
  await goalSheet.getByRole("button", { name: "Сменить цель" }).click();
  await expect(goalSheet.locator('[data-activation-goal="expenses"]')).toBeVisible();
  await goalSheet.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(goalSheet.getByLabel("Не помню прошлую историю обслуживания")).toBeChecked();

  // Switching to Car B keeps Car B's goal state isolated
  await page.goto(`/?car=${second.id}`);
  await expect(page.locator(".auto-id")).toContainText("VW Polo");
  await page.getByRole("button", { name: "Помогите начать" }).click();
  await expect(page.locator('[data-activation-goal="expenses"]')).toBeVisible();
  await page.locator('[data-activation-goal="service"]').click();
  await expect(page.getByLabel("Не помню прошлую историю обслуживания")).not.toBeChecked();

  // Back to Car A: skip goal, record an expense (ending first-run), reload -> resume button remains available
  await page.goto(`/?car=${first.car.id}`);
  await expect(page.getByRole("button", { name: "Начать план с сегодня" })).toBeVisible();
  await page.getByRole("button", { name: "Пропустить" }).click();
  await expect(page.getByRole("button", { name: "Выбрать цель" })).toBeVisible();

  await expect(
    await page.request.post(`${first.path}/expenses`, {
      data: { date: "2026-12-12", category: "wash", amountKopecks: 95000 },
    }),
  ).toBeOK();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Первая запись" })).toHaveCount(0);
  const resumeBtn = page.getByRole("button", { name: "Выбрать цель" });
  await expect(resumeBtn).toBeVisible();

  // Resuming stays open across reload
  await resumeBtn.click();
  await expect(page.locator('[data-activation-goal="estimates"]')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-activation-goal="estimates"]')).toBeVisible();
  await page.locator('[data-activation-goal="expenses"]').click();
  await expect(page.getByRole("button", { name: "Добавить расход", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Записать первый расход", exact: true })).toHaveCount(0);
});

test("goals route to real expense, service unknown-history, estimate, import (RUB & USD), and resale actions", async ({ page }) => {
  const rub = await loginCar(page, 987654322, { name: "Mazda CX-5", odometerKm: 51000, currency: "RUB" });
  const usdCreated = await page.request.post("/api/v1/cars", {
    data: { name: "Honda Civic", currency: "USD" },
  });
  await expect(usdCreated).toBeOK();
  const usdCar = (await usdCreated.json()).car as { id: number };

  const events: Array<{ step?: string; outcome?: string; detail?: string }> = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/api/v1/onboarding/events")) {
      events.push(req.postDataJSON());
    }
  });

  await page.goto(`/?car=${rub.car.id}`);
  await expect(page.locator(".auto-id")).toContainText("Mazda CX-5");
  await page.getByRole("button", { name: "Помогите начать" }).click();

  // 1. Expenses goal -> real expense dialog + single manual action_selected event
  await page.locator('[data-activation-goal="expenses"]').click();
  await page.getByRole("button", { name: "Записать первый расход" }).click();
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toBeHidden();
  await expect.poll(() => events.filter((e) => e.outcome === "action_selected" && e.detail === "manual").length).toBe(1);

  // 2. Estimates goal -> real estimate dialog
  await page.getByRole("button", { name: "Сменить цель" }).click();
  await page.locator('[data-activation-goal="estimates"]').click();
  await page.getByRole("button", { name: "Проверить смету СТО" }).click();
  await expect(page.getByRole("dialog", { name: "Проверка сметы" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Проверка сметы" })).toBeHidden();

  // 3. Import goal (RUB) -> bank statement and CSV import
  await page.getByRole("button", { name: "Сменить цель" }).click();
  await page.locator('[data-activation-goal="import"]').click();
  await page.getByRole("button", { name: "Выписка из банка" }).click();
  await expect(page.getByRole("dialog", { name: "Выписка из банка" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Выписка из банка" })).toBeHidden();

  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.getByRole("button", { name: "Таблица CSV / Excel" }).click();
  await expect(page.getByRole("dialog", { name: "Загрузка из таблицы" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Загрузка из таблицы" })).toBeHidden();
  expect(events.filter((e) => e.outcome === "action_selected" && e.detail === "last_order")).toHaveLength(0);

  // 4. Resale goal -> real Service Book
  await page.getByRole("button", { name: "Сменить цель" }).click();
  await page.locator('[data-activation-goal="resale"]').click();
  await page.getByRole("button", { name: "Открыть сервисную книжку" }).click();
  await expect(page.getByRole("heading", { name: "Сервисная книжка" })).toBeVisible();
  await page.getByRole("button", { name: "Назад к Авто" }).click();
  await expect(page.locator(".auto-id")).toContainText("Mazda CX-5");

  // 5. Service goal with unknown history -> opens calendar setup directly with unknown-history active
  await page.getByRole("button", { name: "Сменить цель" }).click();
  await page.locator('[data-activation-goal="service"]').click();
  await page.getByLabel("Не помню прошлую историю обслуживания").check();
  await page.getByRole("button", { name: "Начать план с сегодня" }).click();
  await expect(page.getByRole("button", { name: "Не помню / ТО ещё не было" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Дата следующего ТО")).toBeVisible();

  // 6. USD car import routes directly to CSV without crediting last_order
  await page.goto(`/?car=${usdCar.id}`);
  await expect(page.locator(".auto-id")).toContainText("Honda Civic");
  await page.getByRole("button", { name: "Помогите начать" }).click();
  await page.locator('[data-activation-goal="import"]').click();
  await expect(page.getByRole("button", { name: "Выписка из банка" })).toHaveCount(0);
  await page.getByRole("button", { name: "Таблица CSV / Excel" }).click();
  await expect(page.getByRole("dialog", { name: "Загрузка из таблицы" })).toBeVisible();
  expect(events.filter((e) => e.outcome === "action_selected" && e.detail === "last_order")).toHaveLength(0);
});

test("Service empty states preserve mileage template intervals, clear hidden dueDate, and separate offline unavailable vs read-only", async ({ page }) => {
  const active = await loginCar(page, 987654323, { name: "Toyota Camry", odometerKm: 54000 });
  const secondCreated = await page.request.post("/api/v1/cars", {
    data: { name: "Audi A4" },
  });
  await expect(secondCreated).toBeOK();
  const secondCar = (await secondCreated.json()).car as { id: number };

  await page.goto(`/?car=${active.car.id}`);
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();

  // Plan empty state offers starter templates, work order upload, and estimate check
  await expect(page.getByText("В плане пока нет работ.")).toBeVisible();
  await expect(page.locator(".plan-empty").getByRole("button", { name: "Загрузить заказ-наряд" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Проверить смету" })).toBeVisible();

  // Oil template preserves both 12 mo and 10,000 km; unchecking unknown history drops custom dueDate
  await page.getByRole("button", { name: /Замена масла и фильтра/ }).click();
  const dialog = page.getByRole("dialog", { name: "Добавить задачу" });
  await expect(dialog.locator('select[name="period"]')).toHaveValue("both");
  await expect(dialog.locator('input[name="months"]')).toHaveValue("12");
  await expect(dialog.locator('input[name="km"]')).toHaveValue("10000");

  await dialog.locator('input[name="unknownHistory"]').check();
  await dialog.locator('input[name="dueDate"]').fill("2027-06-15");
  await dialog.locator('input[name="unknownHistory"]').uncheck();
  await expect(dialog.locator('input[name="dueDate"]')).toHaveCount(0);
  await dialog.getByRole("button", { name: "Добавить в план" }).click();
  await expect(dialog).toBeHidden();

  const savedPlan = await (await page.request.get(`${active.path}/maintenance`)).json();
  expect(savedPlan.items).toMatchObject([
    {
      title: "Замена масла и фильтра",
      intervalMonths: 12,
      intervalKm: 10000,
      dueOdometerKm: 64000,
    },
  ]);
  expect(savedPlan.items[0].dueDate).not.toBe("2027-06-15");

  // History empty state offers record work, work order upload, and estimate check
  await page.getByRole("tab", { name: "История", exact: true }).click();
  await expect(page.getByText("Выполненных работ пока нет.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Записать работу", exact: true })).toBeVisible();
  await expect(page.locator(".plan-empty").getByRole("button", { name: "Загрузить заказ-наряд" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Проверить смету" })).toBeVisible();

  // Offline with no cached history data shows unavailable status, NOT empty-history copy.
  // Switch to the second car in-app so the Service JS chunk is already loaded while its queries are uncached.
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.locator(".auto-id :is(h1, h2) button").click();
  const picker = page.getByRole("dialog", { name: "Мои авто", exact: true });
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: /Audi A4/ }).click();
  await expect(page.locator(".auto-id")).toContainText("Audi A4");
  await page.context().setOffline(true);
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await page.getByRole("tab", { name: "История", exact: true }).click();
  await expect(page.getByText("Нет подключения к интернету.")).toBeVisible();
  await expect(page.getByText("Выполненных работ пока нет.")).toHaveCount(0);
  await page.context().setOffline(false);

  // Archived (read-only) car hides write actions across Home, Service, and Expenses
  await expect(await page.request.post(`/api/v1/cars/${secondCar.id}/archive`)).toBeOK();
  await page.goto(`/?car=${secondCar.id}`);
  await expect(page.getByText("Автомобиль в архиве — история доступна только для просмотра.")).toBeVisible();
  await expect(page.locator('[data-activation-goal]')).toHaveCount(0);

  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await expect(page.getByText("В режиме просмотра план обслуживания нельзя изменить.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Добавить работу" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Загрузить заказ-наряд" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(page.getByText("Автомобиль в архиве — расходы доступны только для просмотра.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Фото чека" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Мойка" })).toHaveCount(0);
});

test("Expenses empty states offer templates, receipt, import, offline template entry, and empty-month navigation", async ({ page }) => {
  const userId = 815400 + page.viewportSize()!.width;
  const active = await loginCar(page, userId, { name: "Kia Ceed", odometerKm: 28000 });

  await page.goto(`/?car=${active.car.id}`);
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();

  // First-run empty Expenses offers templates, receipt, bank statement, CSV import, work order
  await expect(page.getByText("В этом месяце пока нет расходов")).toBeVisible();
  await expect(page.getByText("Начните с быстрого шаблона, фото чека или импорта истории.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Фото чека" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Выписка из банка" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Импорт CSV / Excel" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Заказ-наряд" })).toBeVisible();

  // Quick template opens real expense sheet
  await page.getByRole("button", { name: "Мойка" }).click();
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toBeHidden();

  // Offline with cached empty summary keeps templates available while hiding online-only actions
  await page.context().setOffline(true);
  await expect(page.getByText("Без интернета доступен ручной ввод по шаблону; чеки и импорт работают онлайн.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Заправка" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Фото чека" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Выписка из банка" })).toHaveCount(0);
  await page.context().setOffline(false);

  // With prior-month history, current empty month is distinguished from first-run and jumps to prior month
  await expect(
    await page.request.post(`${active.path}/expenses`, {
      data: { date: "2026-11-18", category: "fuel", amountKopecks: 310000 },
    }),
  ).toBeOK();
  await page.reload();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(page.getByText("В этом месяце записей нет, но есть история за другие периоды.")).toBeVisible();
  await page.getByRole("button", { name: /Открыть ноябрь 2026/i }).click();
  await expect(page.locator(".mobile-month-total")).toContainText(/3\s100/);
});
