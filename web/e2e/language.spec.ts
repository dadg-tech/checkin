import { closeProfile, expect, getActiveCar, openCarTab, openExpense, openProfile, test } from "./garage.ts";

test.describe("language catalog startup", () => {
  test.use({ serviceWorkers: "allow" });
  for (const lang of ["ru", "en"] as const) {
    test(`only the ${lang} catalog loads and the first offline reload retains it`, async ({ page, context }) => {
      await page.route("https://telegram.org/**", route => route.abort());
      await page.addInitScript(lang => localStorage.setItem("checkin.language", lang), lang);
      const catalogs = new Set<string>();
      page.on("request", request => {
        const match = new URL(request.url()).pathname.match(/^\/assets\/messages-(ru|en)-/);
        if (match?.[1]) catalogs.add(match[1]);
      });
      const heading = page.getByRole("heading", { name: lang === "en" ? "Expenses and service" : "Расходы и сервис" });
      await page.goto("/");
      await expect(heading).toBeVisible();
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      expect([...catalogs]).toEqual([lang]);
      const title = lang === "en" ? "Check-in — My garage" : "Чек-ин — личный гараж";
      await context.setOffline(true);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await expect(page).toHaveTitle(title);
      await expect(page.locator(".app-canvas")).toBeVisible();
      await context.setOffline(false);
      await page.goto("/parts/");
      await expect(page).toHaveTitle(lang === "en" ? "Parts and tires · Check-in" : "Запчасти и шины · Чек-ин");
      expect([...catalogs]).toEqual([lang]);
    });
  }
});

test("spreadsheet messages load in the selected language only when opening import", async ({ page }) => {
  const sections: string[] = [];
  page.on("request", request => {
    const name = new URL(request.url()).pathname.match(/messages-([a-z]+-(?:ru|en))-/);
    if (name?.[1]) sections.push(name[1]);
  });
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785410000 + page.viewportSize()!.width },
  })).toBeOK();
  await page.goto("/");
  await openProfile(page, "export");
  expect(sections).toEqual([]);
  await page.getByRole("button", { name: "Upload expense spreadsheet" }).click();
  await expect(page.getByRole("dialog", { name: "Import spreadsheet" })).toBeVisible();
  expect(sections).toEqual(["csv-en"]);
});

test("language persists through login, expense entry and switching back from profile", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Расходы и сервис" })).toBeVisible();
  await expect(page.getByText(/на учебных данных/)).toBeVisible();
  const languageButton = page.getByRole("button", { name: "English (beta)" });
  await expect(languageButton).toHaveText("EN");
  await languageButton.click();
  await expect(page.getByRole("heading", { name: "Expenses and service" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open demo garage" })).toBeVisible();
  await expect(page.getByText(/with sample data/)).toBeVisible();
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
  await page.keyboard.press("Escape");
  const vehicles = page.getByRole("dialog", { name: "Vehicles", exact: true });
  await expect(vehicles.getByRole("button", { name: /^Add and archive cars/ })).toBeFocused();
  await closeProfile(page);
  const reminders = await openProfile(page, "reminders");
  const city = reminders.getByRole("combobox", { name: "Forecast city" });
  await city.click();
  await reminders.getByRole("option", { name: "Moscow", exact: true }).click();
  await expect(city).toHaveText("Moscow");
  await expect(city).toBeEnabled();
  await expect(city).toHaveAttribute("aria-expanded", "false");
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
  const connect = panel.getByRole("button", { name: "Connect calendar" });
  await expect(connect).toBeVisible();
  await expect(panel.getByRole("switch")).toHaveCount(0);
  await panel.getByText("Choose events to include").click();
  await expect(panel.getByRole("switch")).toHaveCount(5);
  await panel.getByRole("switch", { name: "Warranties" }).click();
  await page.route("**/api/v1/calendar/feed", route => route.fulfill({
    status: 403, json: { error: { code: "reauth_required", message: "Войдите заново." } },
  }), { times: 1 });
  await connect.click();
  await expect(panel.getByRole("alert")).toContainText("Sign in again");
  await expect(connect).toBeDisabled();
  await panel.getByRole("button", { name: "Local sign-in (dev)" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(connect).toBeEnabled();
  await connect.click();
  await expect(panel.getByRole("link", { name: "Subscribe in Apple Calendar" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Copy: Google Calendar link" })).toBeVisible();
  await expect(panel.getByRole("switch", { name: "Warranties" })).not.toBeChecked();
  await panel.getByRole("button", { name: "Disconnect" }).click();
  await panel.getByRole("button", { name: "Confirm disconnection" }).click();
  await expect(panel.getByRole("status")).toHaveText("Calendar sync is off.");
  await expect(connect).toBeVisible();
});

test("calendar replacement returns from the configured login without replacing a link automatically", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  const telegramId = 785410000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await expect(await page.request.post("/api/v1/calendar/feed", { data: {} })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: { ...session, dadgLinked: true,
      authModes: { ...session.authModes, devBypass: false, dadgId: true, telegramOidc: true } } });
  });
  let attempts = 0;
  await page.route("**/api/v1/calendar/feed", route => {
    if (route.request().method() !== "POST") return route.continue();
    attempts++;
    return route.fulfill({ status: 403, json: { error: { code: "reauth_required" } } });
  });
  await page.route("**/api/v1/auth/dadg/login?*", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(route.request().method()).toBe("GET");
    expect(params.get("reauth")).toBe("1");
    expect(params.get("return_to")).toBe("/");
    expect(params.get("action")).toBe("calendar");
    return route.fulfill({ status: 200, contentType: "text/html", body: '<script>location.replace("/?action=calendar")</script>' });
  });
  await page.goto("/");
  const panel = (await openProfile(page, "calendar")).getByRole("region", { name: "Calendar sync" });
  const replace = panel.getByRole("button", { name: "Replace link" });
  await replace.click();
  await panel.getByRole("button", { name: "Confirm replacement" }).click();
  await expect(replace).toBeDisabled();
  await expect(panel.getByRole("link", { name: /Telegram/ })).toHaveAttribute("href", /action=calendar/);
  await panel.getByRole("link", { name: /DADG ID/ }).click();
  await expect(replace).toBeEnabled();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(1);
});
