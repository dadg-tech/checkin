import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, openProfile, test } from "./garage.ts";

test("forecast selection keeps focus inside reminder settings", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 712361000 + page.viewportSize()!.width);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  await page.goto("/");
  const sheet = await openProfile(page, "reminders");
  const city = sheet.getByRole("combobox", { name: "Город для прогноза" });
  await city.click();
  const option = page.getByRole("option", { name: "Москва", exact: true });
  await expect(option).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(option).toBeHidden();
  await expect(city).toBeFocused();
  await city.click();
  await option.click();
  await expect(city).toHaveText("Москва");
  await expect(sheet).toBeVisible();
});
