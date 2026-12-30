import { expect, getActiveCar, installTelegramBackButton, openServiceSection, test } from "./garage.ts";

test("seasonal recommendation focuses the loaded tire section and Back restores the recommendation", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await installTelegramBackButton(page);
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743290000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Kia Rio", odometerKm: 42000 } })).toBeOK();
  await page.route(`**${path}/recommendations`, route => route.fulfill({ json: {
    asOf: "2026-10-10", items: [{
      key: "winter", kind: "seasonal", title: "Шины", season: "winter", severity: "info", targetType: "tires",
    }],
  } }));
  await page.goto("/");
  await page.locator("#tab-maintenance").click();
  const opener = page.locator('[data-route-opener="seasonal-tires"]');
  await opener.press("Enter");
  const title = page.locator(".tire-sets #tires-heading");
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  await expect(page.locator(".tire-set-row").first()).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await expect(opener).toBeFocused();
  await expect(opener).toBeInViewport();
});

test("сезонный осмотр учитывает комплект шин и повторно использует шаблон машины", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210071 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/tires/changeovers`, {
    data: { season: "summer", date: "2025-05-01", odometerKm: 42_000 },
  })).toBeOK();
  await page.clock.setFixedTime(new Date("2026-03-05T12:00:00Z"));
  await page.goto("/");
  await openServiceSection(page, "Проблемы");
  const open = page.getByRole("button", { name: /Чек-листы осмотра/ });
  const sheet = page.getByRole("dialog");
  const prep = sheet.getByRole("region", { name: "Сезонная подготовка" });
  const season = (name: string) => prep.getByRole("button", { name, exact: true });
  const summer = prep.getByRole("button", { name: /Подготовка к лету/ });

  await open.click();
  await expect(season("Весна")).toHaveAttribute("aria-pressed", "true");
  await season("Зима").click();
  await expect(prep).toContainText("Зимние шины");
  await season("Лето").click();
  await expect(prep).toContainText("Летние шины — по журналу на машине");
  expect(await sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await summer.click();
  await expect(sheet.getByLabel("Название")).toHaveValue("Подготовка к лету");
  await expect(sheet.getByLabel("Пункты", { exact: true })).toHaveValue(/Работа кондиционера/);
  await sheet.getByLabel("Пункты", { exact: true }).fill("Работа кондиционера\nЛетние шины");
  await sheet.getByRole("button", { name: "Сохранить и начать" }).click();

  for (let i = 0; i < 2; i++) {
    await sheet.getByRole("group", { name: "Работа кондиционера" }).getByRole("button", { name: "Не ОК" }).click();
    await sheet.getByRole("group", { name: "Летние шины" }).getByRole("button", { name: "ОК", exact: true }).click();
    await sheet.getByRole("button", { name: "Завершить осмотр" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("region", { name: "Открытые проблемы" }).getByText("Работа кондиционера")).toHaveCount(1);
    if (i === 0) {
      await open.click();
      await season("Лето").click();
      await expect(prep).toContainText("Замечаний — 1");
      await expect(summer).toContainText("2 пункта");
      await summer.click();
    }
  }
  expect((await (await page.request.get(`${path}/inspection-templates`)).json()).items).toHaveLength(1);
  expect((await (await page.request.get(`${path}/inspections`)).json()).items).toHaveLength(2);
});
