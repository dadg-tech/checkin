import { expect, expenseAmount, expenseSave, getActiveCar, isMobileGarage, openCompactMore, openExpense, openJournal, test } from "./garage.ts";

test("в режиме просмотра расход можно прочитать без случайных правок", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-15T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  const login = await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 745620000 + page.viewportSize()!.width },
  });
  await expect(login).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  const record = await page.request.post(`${path}/expenses`, {
    data: { amountKopecks: 85000, category: "wash", date: "2026-01-15", comment: "Мойка кузова" },
  });
  await expect(record).toBeOK();
  const cars = [{ ...car, writesAllowed: false }];
  const session = { ...await login.json(), cars };
  await page.route("**/api/v1/auth/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/v1/cars", (route) => route.fulfill({ json: { cars } }));
  await page.goto(`/?car=${car.id}&expense=${(await record.json()).id}&tab=journal`);
  const form = page.getByRole("dialog", { name: "Просмотр расхода" });
  await expect(form.getByLabel(/Сумма в рублях/)).toHaveValue("850");
  await expect(form.getByLabel("Заметка")).toHaveJSProperty("readOnly", true);
  await expect(form.getByRole("button", { name: "Вчера" })).toBeDisabled();
  await expect(form.getByRole("button", { name: /Сохранить|Повторить расход|Удалить запись/ })).toHaveCount(0);
  await expect(form.getByRole("button", { name: /Добавить гарантию|Прикрепить чек/ })).toHaveCount(0);
  await form.getByRole("button", { name: "Закрыть" }).click();
  await expect(form).toBeHidden();
  await openJournal(page);
  await page.getByRole("button", { name: /Мойка кузова/ }).click();
  const details = page.getByRole("dialog", { name: "Мойка" });
  await expect(details).toContainText("Мойка кузова");
  await expect(details.getByRole("button", { name: /Сохранить|Изменить|Удалить/ })).toHaveCount(0);
});

test("форма расхода связывает ошибку с полем и сохраняет только исправленную запись", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 745610000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const posted: unknown[] = [];
  const tracked: { event: string; draftId: string }[] = [];
  page.on("response", (response) => {
    if (response.status() === 204 && new URL(response.url()).pathname === `${path}/analytics/events`) {
      tracked.push(response.request().postDataJSON());
    }
  });
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `${path}/expenses`) {
      posted.push(request.postDataJSON());
    }
  });
  await page.goto("/");
  const form = await openExpense(page);
  const amount = expenseAmount(page);
  const save = expenseSave(page);
  const alert = form.getByRole("alert");
  await expect(amount).toBeFocused();
  await expect(alert).toHaveCount(0);
  await amount.fill("1,333");
  await amount.press("Tab");
  await expect(amount).toHaveAccessibleDescription(/двух знаков/);
  if (await isMobileGarage(page)) {
    // The phone form explains the problem next to the field and keeps the save button off.
    await expect(save).toBeDisabled();
  } else {
    await save.click();
    await expect(amount).toBeFocused();
  }
  await amount.fill("2 500,50");
  await expect(save).toBeEnabled();
  await expect(alert).toHaveCount(0);

  const date = form.getByLabel("Дата расхода");
  const originalDate = await date.inputValue();
  await date.fill("");
  await save.click();
  await expect(date).toBeFocused();
  await expect(date).toHaveAccessibleDescription(/Проверьте дату/);
  for (const control of [date, save]) {
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await date.fill(originalDate);
  await expect(alert).toHaveCount(0);

  await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
  for (const value of ["99999,99", "99 999 999,99", "2 500,50"]) {
    await amount.fill(value);
    expect(await amount.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  const liters = form.getByLabel("Объём, л", { exact: true });
  await expect(form.getByRole("button", { name: "Добавить чек или комментарий", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(liters).toBeVisible();
  await liters.fill("0");
  await save.click();
  await expect(liters).toHaveAttribute("aria-invalid", "true");
  await expect(liters).toHaveAccessibleDescription(/Проверьте количество литров/);
  await expect(liters).toBeFocused();
  await liters.fill("40");
  await expect(alert).toHaveCount(0);

  const odometer = form.getByLabel("Пробег, км");
  await liters.press("Enter");
  const price = form.getByLabel("Цена, ₽/л");
  await expect(price).toBeFocused();
  await price.press("Enter");
  await expect(amount).toBeFocused();
  await openCompactMore(page);
  const comment = form.getByLabel("Комментарий", { exact: true });
  await comment.fill("АИ-95");
  const details = form.locator("#rec-details-toggle");
  await details.click();
  await expect(comment).toBeHidden();
  await details.click();
  await expect(comment).toHaveValue("АИ-95");
  await odometer.fill("1,5");
  await save.click();
  await expect(odometer).toBeFocused();
  await expect(odometer).toHaveAccessibleDescription(/Проверьте пробег/);
  await expect(odometer).toBeInViewport({ ratio: 1 });
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  const body = form.locator(".panel-body");
  expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(posted).toHaveLength(0);
  await odometer.fill("84 200");
  await expect(alert).toHaveCount(0);
  await save.click();
  await expect(form).toBeHidden();
  expect(posted).toMatchObject([{ amountKopecks: 250050, liters: 40, odometerKm: 84200 }]);
  await expect.poll(() => [...new Set(tracked.map(({ event }) => event))].sort()).toEqual([
    "expense_draft_shown", "expense_save_failed", "expense_started",
  ]);
  const draftId = tracked.find(({ event }) => event === "expense_started")?.draftId;
  expect(draftId).toMatch(/^[0-9a-f-]{36}$/);
  for (const entry of tracked) {
    expect(entry).toEqual({ event: entry.event, draftId });
  }
});

test("отмена удаления сохраняет возврат и детали расхода", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 745630000 + page.viewportSize()!.width },
  })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  const url = path + "/expenses";
  const original = await page.request.post(url, {
    data: { category: "service", amountKopecks: 100000, date: "2026-01-01" },
  });
  await expect(original).toBeOK();
  const data = {
    category: "service", amountKopecks: 30000, date: "2026-02-01", datePrecision: "month",
    refundOfExpenseId: (await original.json()).id, refundReason: "Гарантия",
    subcategory: "tire_set", externalTransactionId: "return-1",
    links: [{ type: "external", targetType: "external", targetId: 42 }],
    lineItems: [{ kind: "work", name: "Замена", quantity: 1, amountKopecks: 30000 }],
  };
  const refund = await page.request.post(url, { data });
  await expect(refund).toBeOK();
  await page.goto(`/?car=${car.id}&expense=${(await refund.json()).id}&tab=journal`);
  await page.getByRole("dialog", { name: "Изменить расход" }).getByText("Действия с расходом", { exact: true }).click();
  await page.getByRole("button", { name: "Удалить запись", exact: true }).click();
  await page.getByRole("button", { name: "Да, удалить" }).click();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(page.getByText("Запись восстановлена", { exact: true })).toBeVisible();
  const list = await page.request.get(url + "?month=2026-02");
  expect((await list.json()).items).toMatchObject([{ ...data, isRefund: true }]);
});
