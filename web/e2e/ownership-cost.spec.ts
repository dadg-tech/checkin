import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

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
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  const summary = page.getByRole("region", { name: "Итог за месяц" });
  await expect(summary).toContainText("45 500 ₽");
  await summary.getByRole("button", { name: /Стоимость владения/ }).click();
  await expect(summary).toContainText("Шины 1 000 ₽");
  await expect(summary).toContainText("6,50 ₽/км");
  const checkbox = summary.getByRole("checkbox", { name: /Изменение цены авто/ });
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await expect(summary).toContainText("12,50 ₽/км");
  await expect(summary).toContainText("416,67 ₽/день");
  await expect(summary).toContainText("12 500 ₽");
  expect(await page.getByRole("main").evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await summary.getByRole("button", { name: "По оплате" }).click();
  await expect(summary).toContainText("45 500 ₽");
  expect(marketRequests).toBe(1);
});
