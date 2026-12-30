import { chooseCostMode, expect, getActiveCar, openAnalytics, openCarTab, test } from "./garage.ts";

test("ownership costs open price tracking and keep the report available after cancellation", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 782113000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Kia Rio", odometerKm: 40_000 } })).toBeOK();
  await expect(await page.request.post(path + "/expenses", {
    data: { date: "2026-12-05", category: "parking", amountKopecks: 20_000 },
  })).toBeOK();
  await page.route("**" + path + "/market", route => route.fulfill({ json: { watch: null } }));
  await page.route("**" + path + "/market/models", route => route.fulfill({
    json: { items: [{ id: "kia/rio", make: "Kia", name: "Rio" }] },
  }));
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  if (width < 768) await page.locator("[data-show-report]").click();
  await page.getByRole("button", { name: "Аналитика и выписки" }).click();
  await page.getByRole("dialog", { name: "Аналитика и выписки" }).getByRole("button", { name: "Стоимость владения" }).click();
  const costs = page.getByRole("dialog", { name: "Стоимость владения" });
  await expect(costs.getByRole("heading", { name: "Стоимость владения за месяц" })).toBeVisible();
  await expect(costs).toContainText("распределяем по сроку или пробегу");
  await expect(costs.getByRole("checkbox", { name: /Изменение цены авто/ })).toBeDisabled();
  await costs.getByRole("button", { name: "Настроить мониторинг цен" }).click();
  const editor = page.getByRole("dialog", { name: "Сравнение цен" });
  await expect(editor.getByRole("combobox", { name: "Модель" })).toHaveValue("kia/rio");
  await editor.getByRole("button", { name: "Отмена" }).click();
  await expect(editor).toBeHidden();
  await expect(costs).toBeVisible();
  const repair = costs.locator(".repair-sell-card");
  await repair.getByRole("button", { name: "Настроить цены объявлений" }).click();
  await expect(editor.getByRole("combobox", { name: "Модель" })).toHaveValue("kia/rio");
  await editor.getByRole("button", { name: "Отмена" }).click();
  await expect(repair).toBeVisible();
});

test("износ шин заменяет покупку в TCO, а цены объявлений учитываются по выбору", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2025-04-28T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 782110000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const purchase = await page.request.post(path + "/expenses", {
    data: { date: "2025-04-01", category: "service", amountKopecks: 4000000, comment: "Летние шины", odometerKm: 10000 },
  });
  await expect(purchase).toBeOK();
  await expect(await page.request.post(path + "/tires/changeovers", {
    data: { season: "summer", date: "2025-04-01", odometerKm: 10000 },
  })).toBeOK();
  await expect(await page.request.post(path + "/expenses", {
    data: { date: "2025-04-22", category: "fuel", amountKopecks: 550000, odometerKm: 11000 },
  })).toBeOK();
  let marketRequests = 0;
  await page.route("**" + path + "/market", route => {
    marketRequests++;
    return route.fulfill({ json: { watch: {
      model: { id: "kia/rio", make: "Kia", name: "Rio" }, year: 2018, stale: false, updatedAt: "2025-04-30",
      sourceUrl: "https://example.org",
      months: [
        { month: "2025-03", priceKopecks: 131000000, listingCount: 50 },
        { month: "2025-04", priceKopecks: 130400000, listingCount: 55 },
      ],
    } } });
  });
  await page.goto("/");
  await openCarTab(page);
  await page.locator('[data-section="tires-heading"]').scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: /^Летние/ }).click();
  const editor = page.getByRole("dialog", { name: "Летние шины" });
  await editor.getByLabel("Дата покупки").fill("2025-04-01");
  await editor.getByLabel("Расход на шины").selectOption(String((await purchase.json()).id));
  await expect(editor.getByLabel("Ресурс комплекта, км")).toHaveValue("40000");
  await editor.getByRole("button", { name: "Сохранить" }).click();
  await expect(editor).toBeHidden();
  await openAnalytics(page);
  const summary = page.getByRole("region", { name: "Итог за месяц" });
  await expect(summary).toContainText("45 500 ₽");
  await chooseCostMode(page, "ownership");
  await expect(summary).toContainText("Шины 1 000 ₽");
  await expect(summary).toContainText("6,50 ₽/км");
  const checkbox = summary.getByRole("checkbox", { name: /Изменение цены авто/ });
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await expect(summary).toContainText("12,50 ₽/км");
  await expect(summary).toContainText("416,67 ₽/день");
  await expect(summary).toContainText("12 500 ₽");
  expect(await page.getByRole("main").evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await chooseCostMode(page, "cash");
  await expect(summary).toContainText("45 500 ₽");
  expect(marketRequests).toBe(1);
});
