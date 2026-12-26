import { closeProfile, expect, getActiveCar, openCarTab, openExpense, openProfile, test } from "./garage.ts";

test("language persists through login, expense entry and switching back from profile", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Личный гараж" })).toBeVisible();
  const languageButton = page.getByRole("button", { name: "English (beta)" });
  await expect(languageButton).toHaveText("EN");
  await languageButton.click();
  await expect(page.getByRole("heading", { name: "My garage" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Local sign-in (dev)" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("button", { name: "Русский" })).toHaveText("RU");
  await expect(page).toHaveTitle("Check-in — My garage");

  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785390000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await page.reload();
  await expect(page.getByRole("tabpanel", { name: "Car", exact: true })).toContainText("My car");
  await openCarTab(page);
  const card = page.getByLabel("Car card", { exact: true });
  await expect(card).toContainText("Based on your records, without live sensor readings");
  await expect(card.getByRole("button", { name: "Engine: No data" })).toBeVisible();
  const expense = await openExpense(page);
  await expect(expense.getByText("Fuel", { exact: true })).toBeVisible();
  await page.reload();
  const profile = await openProfile(page, "garage");
  await expect(profile.getByRole("button", { name: "Archive «My car»" })).toBeVisible();
  await closeProfile(page);
  const reminders = await openProfile(page, "reminders");
  await expect(reminders.locator('option[value="moscow"]')).toHaveText("Moscow");
  await closeProfile(page);
  const language = await openProfile(page, "language");
  await language.getByRole("button", { name: "Русский" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(page.getByRole("button", { name: "Новый расход", exact: true })).toBeVisible();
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
  const profile = await openProfile(page, "calendar");
  const panel = profile.getByRole("region", { name: "Calendar sync" });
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
