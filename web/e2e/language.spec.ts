import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("language persists through login, expense entry and switching back from profile", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Личный гараж" })).toBeVisible();
  await page.getByRole("button", { name: "English (beta)" }).click();
  await expect(page.getByRole("heading", { name: "My garage" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Local sign-in (dev)" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveTitle("Check-in — My garage");

  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785390000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await page.reload();
  await expect(page.getByLabel("Car card", { exact: true })).toContainText("My car");
  await openCarTab(page);
  const card = page.getByLabel("Car card", { exact: true });
  await expect(card).toContainText("Based on your records, without live sensor readings");
  await expect(card.getByRole("button", { name: "Engine: No data" })).toBeVisible();
  await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
  const expense = page.getByRole("dialog", { name: "New expense" });
  await expect(expense.getByText("Fuel", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Profile", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Archive «My car»" })).toBeVisible();
  await expect(page.locator('option[value="moscow"]')).toHaveText("Moscow");
  await page.getByRole("button", { name: "Русский" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  await expect(page.getByRole("button", { name: "Добавить расход", exact: true }).first()).toBeVisible();
});

test("calendar settings, access errors and link controls follow the selected language", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785400000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await page.goto("/");
  await page.getByRole("button", { name: "Profile", exact: true }).first().click();
  const panel = page.getByRole("region", { name: "Calendar sync" });
  await panel.getByRole("button", { name: "Calendar sync" }).click();
  await expect(panel.getByRole("switch")).toHaveCount(5);
  await panel.getByRole("switch", { name: "Warranties" }).click();
  const connect = panel.getByRole("button", { name: "Connect calendar" });
  await page.route("**/api/v1/calendar/feed", route => route.fulfill({
    status: 403, json: { error: { code: "reauth_required", message: "Войдите заново." } },
  }), { times: 1 });
  await connect.click();
  await expect(panel.getByRole("alert")).toContainText("Sign in again");
  await connect.click();
  await expect(panel.getByRole("link", { name: "Subscribe in Apple Calendar" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Copy: Google Calendar link" })).toBeVisible();
  await expect(panel.getByRole("switch", { name: "Warranties" })).not.toBeChecked();
  await panel.getByRole("button", { name: "Disconnect" }).click();
  await panel.getByRole("button", { name: "Confirm disconnection" }).click();
  await expect(panel.getByRole("status")).toHaveText("Calendar sync is off.");
  await expect(connect).toBeVisible();
});
