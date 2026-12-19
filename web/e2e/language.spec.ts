import { expect, getActiveCar, test } from "./garage.ts";

test("language persists through login, expense entry and switching back from profile", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Личный гараж" })).toBeVisible();
  await page.getByRole("button", { name: "English (beta)" }).click();
  await expect(page.getByRole("heading", { name: "My garage" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Local sign-in (dev)" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785390000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await page.reload();
  await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
  const expense = page.getByRole("dialog", { name: "New expense" });
  await expect(expense.getByText("Fuel", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Profile", exact: true }).first().click();
  await page.getByRole("button", { name: "Русский" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  await expect(page.getByRole("button", { name: "Добавить расход", exact: true }).first()).toBeVisible();
});
