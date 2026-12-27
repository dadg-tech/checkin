import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("справочник BMW подбирает G28 и создаёт реальный осмотр из выбранных материалов", async ({ page }, info) => {
  await page.route("https://telegram.org/**", route => route.abort());
  if (info.project.name === "webkit-390") await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "light"));
  const telegramId = 781200000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: {
    name: "BMW 320Li", spec: "G28 · B48 · 2022", odometerKm: 48320,
  } })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const sheet = page.getByRole("dialog");
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  const guide = page.getByRole("button", { name: /Справочник BMW/ });
  async function capture(_name: string) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await expect.poll(() => sheet.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await guide.click();
  await expect(sheet.getByRole("heading", { name: "BMW 320Li" })).toBeVisible();
  await expect(sheet.getByLabel("Год выпуска")).toHaveValue("2022");
  await capture("units");
  await sheet.getByText("Характеристики и источники").click();
  await expect(sheet.getByText(/156 л.с./)).toBeVisible();
  await button("Слабые места").click();
  await expect(sheet.getByText("Попадание воды в реле стартера")).toHaveCount(0);
  await sheet.getByLabel("Год выпуска").selectOption("2019");
  await expect(sheet.getByText("Попадание воды в реле стартера")).toBeVisible();
  await sheet.getByLabel("Год выпуска").selectOption("2022");
  const search = sheet.getByRole("searchbox");
  await search.fill("антифриз");
  const title = "Утечка у корпуса масляного фильтра";
  await sheet.getByText(title).click();
  await expect(sheet.getByRole("link", { name: /FCP Euro/ })).toHaveAttribute("href", /^https:/);
  await button("Добавить в чек-лист").click();
  await capture("issue");
  await button("Создать чек-лист · 1").click();
  await expect(sheet.getByLabel("Пункты", { exact: true })).toHaveValue(title);
  await button("Сохранить и начать").click();
  await button("ОК").click();
  await button("Завершить осмотр").click();
  await expect(sheet).toBeHidden();
  const result = await page.request.get(path + "/inspections");
  expect((await result.json()).items[0]).toMatchObject({ name: "Осмотр BMW · G28 320Li", items: [title], failedIndexes: [] });
  await guide.click();
  await button("Все BMW").click();
  await search.fill("G20 320i B48");
  await capture("models");
  await sheet.getByRole("button", { name: /G20.*320i · B48/ }).click();
  await expect(sheet.getByRole("heading", { name: "BMW 320i" })).toBeVisible();
  await button("Модели").click();
  await search.fill("xyz-invalid");
  await button("Сбросить фильтры").click();
  await expect(sheet.getByText("Совпадений нет")).toHaveCount(0);
  await button("Закрыть").click();
  await page.getByRole("button", { name: "Карта", exact: true }).click();
  await page.getByRole("button", { name: "Коробка", exact: true }).click();
  await page.getByRole("button", { name: "Трансмиссия в справочнике BMW" }).click();
  if (await page.locator('.app-viewport[data-layout="compact"]').count()) {
    await expect(page.getByRole("combobox", { name: "Агрегаты" })).toHaveValue("transmission");
  } else {
    await expect(button("Трансмиссия")).toHaveAttribute("aria-pressed", "true");
  }
  await expect(sheet.getByText(/ZF 8HP51 · 320Li LCI/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});
