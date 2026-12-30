import { expect, getActiveCar, test } from "./garage.ts";

test("светлая тема открывается по умолчанию, выбор темы сохраняется", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.emulateMedia({ colorScheme: "light" });
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 739321003 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: "BMW 320Li", odometerKm: 42100 },
  })).toBeOK();
  await page.goto("/");
  const root = page.locator("html");
  const avatar = page.getByRole("button", { name: "Профиль и настройки", exact: true });
  await expect(page.locator(".auto-id")).toContainText("BMW 320Li");
  await expect(root).toHaveAttribute("data-theme", "light");
  await avatar.click();
  await page.locator(".theme-toggle").click();
  await page.locator(".appearance").getByRole("menuitemradio", { name: "Тёмная" }).click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(avatar).toBeVisible();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await avatar.click();
  await page.locator(".theme-toggle").click();
  await page.locator(".appearance").getByRole("menuitemradio", { name: "Светлая" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
});
