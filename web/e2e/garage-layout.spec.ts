import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("графит открывается по умолчанию, выбор темы сохраняется", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.emulateMedia({ colorScheme: "light" });
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 739321003 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: "BMW 320Li", odometerKm: 42100 },
  })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const quick = page.getByRole("button", { name: "Переключить тему" });
  const choose = async (label: string) => {
    if (await quick.isVisible()) return quick.click();
    await page.getByRole("group", { name: "Тема оформления" }).getByRole("button", { name: label }).click();
  };
  const root = page.locator("html");
  await expect(page.getByRole("group", { name: "Вид автомобиля" })).toBeVisible();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await choose("Светлая");
  await expect(root).toHaveAttribute("data-theme", "light");
  await page.reload();
  await openCarTab(page);
  await expect(page.getByRole("group", { name: "Вид автомобиля" })).toBeVisible();
  await expect(root).toHaveAttribute("data-theme", "light");
  await choose("Тёмная");
  await expect(root).toHaveAttribute("data-theme", "dark");
});
