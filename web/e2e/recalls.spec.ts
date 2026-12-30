import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";

test("семейный редактор видит паспортные совпадения и проверку сервисной акции у дилера", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 8755000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  // The public VIN catalog does not decode 8A71. The car supplies the chassis and its passport supplies the engine.
  const profile = { ...car, name: "BMW 330i", spec: "2018", bodyCode: "F30", accessRole: "editor", writesAllowed: true };
  await page.route("**/api/v1/{auth/session,cars}", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), cars: [profile] } });
  });
  await page.route(`**${path}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), ...profile } });
  });
  await expect(await page.request.put(`${path}/passport`, {
    data: { vin: "WBA8A71000A123456", engine: "B48", items: [] },
  })).toBeOK();
  await page.goto("/?tab=maintenance");
  await openServiceSection(page);
  const section = page.getByRole("region", { name: "Отзывы и TSB" });
  await expect(section.getByRole("button", { name: "Скопировать VIN" })).toBeVisible();
  const action = section.getByRole("article").filter({ hasText: "SIB 17 01 21" });
  await expect(action.getByText(/AIR или DCSnet/)).toBeVisible();
  await expect(action.getByRole("link", { name: "Проверить VIN" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Редактировать паспорт" })).toHaveCount(0);

  await page.evaluate(() => localStorage.setItem("checkin.language", "en"));
  await page.goto("/?tab=maintenance");
  await openServiceSection(page, "Plan");
  const translated = page.getByRole("region", { name: "Recalls and TSBs" })
    .getByRole("article").filter({ hasText: "SIB 17 01 21" });
  const title = "Coolant line connection at the cylinder head";
  await expect(translated.getByRole("heading", { name: title })).toBeVisible();
  await expect(translated).toContainText("US vehicles built from 24 April 2015");
  await expect(translated).toContainText("AIR or DCSnet");
  await expect(translated).not.toContainText(/[а-яё]/i);
  const question = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith(path + "/issues"));
  await translated.getByRole("button", { name: "Add to workshop questions" }).click();
  expect((await question).postDataJSON()).toMatchObject({ title, description: expect.stringContaining("AIR or DCSnet") });
});
