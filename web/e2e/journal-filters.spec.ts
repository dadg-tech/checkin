import type { CreateExpenseRequest, Expense } from "../../shared/types.ts";
import { expect, expenseAmount, expenseSave, getActiveCar, openAnalytics, openJournal, test } from "./garage.ts";

test("clearing the journal search keeps the period and category until all filters are reset", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact journal only");
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749536000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  for (const [date, category] of [["2026-11-14", "parking"], ["2026-10-12", "wash"]]) {
    await expect(await page.request.post(path + "/expenses", {
      data: { date, category, amountKopecks: 10_000, comment: "Test" },
    })).toBeOK();
  }
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  const search = page.locator("[data-journal-search]");
  const period = page.locator("[data-journal-period]");
  const category = page.getByRole("combobox", { name: "Категория операций" });
  await category.selectOption("parking");
  await search.fill("Test");
  await page.getByRole("button", { name: "Очистить поиск", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(period).toHaveValue("2026-11");
  await expect(category).toHaveValue("parking");
  await search.fill("Test");
  await page.getByRole("button", { name: /Сбросить фильтры.*поиск.*периоды.*категории/ }).click();
  await expect(search).toHaveValue("");
  await expect(period).toHaveValue("all");
  await expect(category).toHaveValue("");
  await expect(page.locator(".op-row")).toHaveCount(2);
  await period.selectOption("2026-10");
  await category.selectOption("wash");
  await search.fill("Test");
  await page.locator(".m-head").getByRole("button", { name: "Назад", exact: true }).click();
  await page.getByRole("button", { name: /Журнал операций$/ }).click();
  await expect(period).toHaveValue("2026-11");
  await expect(search).toHaveValue("");
  await expect(category).toHaveValue("");
  await expect(page.locator(".op-row")).toHaveCount(1);
});

test("журнал отделяет сумму выбранных операций и сохраняет карточку при отмене удаления", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact journal only");
  const telegramId = 749530000 + width + (page.context().browser()!.browserType().name() === "webkit" ? 1000 : 0);
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  const ids: number[] = [];
  try {
    for (const [day, amountKopecks] of [[14, 10050], [15, 21000], [16, 50000]]) {
      const response = await page.request.post(`${path}/expenses`, {
        data: { category: "parking", date: `2026-11-${day}`, amountKopecks, comment: `Парковка ${day}` },
      });
      await expect(response).toBeOK();
      ids.push((await response.json()).id);
    }
    await page.goto("/");
    await page.getByRole("tab", { name: "Расходы", exact: true }).click();
    await page.getByRole("button", { name: "Журнал операций" }).click();
    const row = (day: number) => page.locator(".op-row").filter({ hasText: `Парковка ${day}` });
    const add = page.getByRole("button", { name: "Новый расход", exact: true });
    await page.getByRole("button", { name: "Выбрать", exact: true }).click();
    await expect(add).toBeHidden();
    await expect(row(15).locator(".op-amt")).toHaveText(/^−210\s₽/);
    await expect(row(14).locator(".op-amt")).toHaveText(/^−100,50\s₽/);
    await row(14).click();
    await row(15).click();
    await expect(page.locator("[data-journal-selected-total]")).toHaveText(/310,50\s₽/);
    await expect(page.locator("[data-journal-total]")).toHaveText(/810,50\s₽/);
    const done = page.locator(".m-head").getByRole("button", { name: "Готово", exact: true });
    await expect(page.getByRole("button", { name: "Инструменты журнала" })).toHaveCount(0);
    await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
    for (const action of [done, ...await page.locator(".journal-batch-bar button").all()]) {
      await expect(action).toBeVisible();
      expect(await action.evaluate(el => el.clientWidth >= 44 && el.clientHeight >= 44 && el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await page.getByRole("button", { name: "Сменить категорию", exact: true }).click();
    const change = page.getByRole("dialog", { name: "Выберите категорию" });
    await expect(change).toContainText("Выбрано: 2");
    await page.keyboard.press("Escape");
    await expect(change).toBeHidden();
    await done.click();
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await expect(add).toBeVisible();
    await row(14).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).not.toContainText("₽/л");
    await expect(dialog.locator("[data-edit-expense]")).toHaveText("Изменить");
    const remove = dialog.getByRole("button", { name: "Удалить расход" });
    await expect(remove).toHaveText("Удалить");
    await remove.click();
    const confirm = dialog.locator("[data-confirm-delete]");
    await expect(confirm).toContainText(/100,50\s₽/);
    await expect(confirm).toContainText(/14 ноя/);
    await confirm.getByRole("button", { name: "Оставить" }).click();
    await expect(dialog).toContainText("Парковка 14");
    await expect(remove).toBeFocused();
  } finally {
    for (const id of ids) await page.request.delete(`${path}/expenses/${id}`);
  }
});

test("поиск и категория сохраняются после исправления расхода и переключения на аналитику", async ({ page }) => {
  const viewportWidth = page.viewportSize()!.width;
  const engine = page.context().browser()!.browserType().name();
  const telegramId = 749500000 + viewportWidth + (engine === "webkit" ? 1000 : 0);
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: "BMW 530i", odometerKm: 84312 },
  })).toBeOK();

  const items = [
    { category: "parking", date: "2026-11-14", amountKopecks: 10050, comment: "Паркинг у вокзала" },
    { category: "parking", date: "2026-10-12", amountKopecks: 21000, comment: "Паркинг в аэропорту" },
    { category: "wash", date: "2026-11-18", amountKopecks: 50000, comment: "Паркинг: мойка рядом" },
  ] satisfies CreateExpenseRequest[];
  const ids: number[] = [];
  try {
    for (const data of items) {
      const response = await page.request.post(`${path}/expenses`, { data });
      await expect(response).toBeOK();
      const expense: Expense = await response.json();
      ids.push(expense.id);
    }
    await page.goto("/?tab=journal");
    await openJournal(page);
    const panel = page.getByRole("main");
    const filter = panel.getByRole("combobox", { name: "Фильтр по категории" });
    const search = panel.getByRole("searchbox", { name: "Поиск по расходам и ремонтам" });
    const current = panel.getByRole("button", { name: /Паркинг у вокзала/ });
    const older = panel.getByRole("button", { name: /Паркинг в аэропорту/ });
    const otherCategory = panel.getByRole("button", { name: /мойка рядом/ });
    await expect(current).toBeVisible();
    await expect(otherCategory).toBeVisible();
    await expect(older).toHaveCount(0);

    await filter.selectOption("parking");
    await expect(otherCategory).toHaveCount(0);
    await search.fill("паркинг");
    await expect(older).toBeVisible();
    await expect(otherCategory).toHaveCount(0);
    await current.click();
    const edit = page.getByRole("dialog", { name: "Изменить расход" });
    await expenseAmount(page).fill("153,75");
    await expenseSave(page).click();
    await expect(edit).toBeHidden();
    await expect(current).toContainText(/153,75\s₽/);
    await expect(search).toHaveValue("паркинг");
    await expect(filter).toHaveValue("parking");

    await openAnalytics(page);
    await expect(panel.getByRole("region", { name: "Итог за месяц" })).toBeVisible();
    await openJournal(page);
    await expect(older).toBeVisible();
    await expect(search).toHaveValue("паркинг");
    await expect(filter).toHaveValue("parking");
    await panel.getByRole("button", { name: "Очистить поиск" }).click();
    await expect(older).toHaveCount(0);
    await expect(current).toBeVisible();
    await expect(panel.getByRole("group", { name: "Выбор месяца" })).toContainText("Ноябрь 2026");
    expect((await filter.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    for (const id of ids) await page.request.delete(`${path}/expenses/${id}`);
  }
});

test("a bulk change from fuel discloses the volume loss and can be cancelled", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749535000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  const created = await page.request.post(path + "/expenses", {
    data: { category: "fuel", date: "2026-11-14", amountKopecks: 200000, liters: 40, comment: "Station" },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await page.getByRole("button", { name: "Выбрать", exact: true }).click();
  await page.locator(".op-row").filter({ hasText: "Station" }).click();
  await page.getByRole("button", { name: "Сменить категорию", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Выберите категорию" });
  const wash = picker.getByRole("button", { name: "Мойка", exact: true });
  await wash.click();
  await expect(picker.getByRole("alert")).toContainText("При смене категории на «Мойка» удалится объём топлива. Записей с объёмом: 1");
  await picker.getByRole("button", { name: "Оставить", exact: true }).click();
  await expect(wash).toBeVisible();
  const getEntry = async () => (await page.request.get(path + "/expenses/" + id)).json();
  expect(await getEntry()).toMatchObject({ category: "fuel", liters: 40 });
  await wash.click();
  await picker.getByRole("button", { name: "Сменить категорию", exact: true }).click();
  await expect(picker).toBeHidden();
  expect(await getEntry()).toMatchObject({ category: "wash", liters: null });
});
