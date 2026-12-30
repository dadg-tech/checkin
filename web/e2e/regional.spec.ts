import { expect, expenseSave, getActiveCar, openCompactMore, openExpense, openProfile, test } from "./garage.ts";

test("miles and US gallons persist on the device and save metric fuel records", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785490000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await page.goto("/");
  const settings = await openProfile(page, "region");
  await expect(settings).toHaveAccessibleName("Region and units");
  await expect(settings.getByText("Selected vehicle’s currency · RUB")).toBeVisible();
  await expect(settings.getByRole("combobox", { name: "Distance" })).toHaveValue("km");
  const region = settings.getByLabel("Dates and numbers");
  await expect(region).toHaveAccessibleDescription("29/12/2026 · 1,234.56");
  await region.selectOption("ru-RU");
  await expect(region).toHaveAccessibleDescription(/29\.12\.2026 · 1\s234,56/);
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("alertdialog", { name: "Close without saving?" });
  await confirm.getByRole("button", { name: "Keep editing" }).click();
  await expect(region).toHaveValue("ru-RU");
  await region.selectOption("en-US");
  await expect(region).toHaveAccessibleDescription("12/29/2026 · 1,234.56");
  await page.getByRole("combobox", { name: "Distance" }).selectOption("mi");
  await page.getByLabel("Fuel volume").selectOption("us");
  await page.getByLabel("Fuel economy").selectOption("mpg-us");
  const save = page.getByRole("button", { name: "Save and reload" });
  await expect(save).toBeInViewport({ ratio: 1 });
  const bounds = (await save.boundingBox())!;
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  await save.click({ position: { x: bounds.width - 8, y: bounds.height / 2 } });
  const form = await openExpense(page);
  await openCompactMore(page);
  await form.getByLabel("Volume, US gal", { exact: true }).fill("10.5");
  await form.getByLabel(/^Price,/).fill("120");
  const mileage = form.getByLabel("Mileage, mi", { exact: true });
  await mileage.pressSequentially("1,23");
  await expenseSave(page).click();
  await expect(mileage).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByText("Check the odometer reading in miles", { exact: true })).toBeVisible();
  await mileage.press("End");
  await mileage.pressSequentially("4");
  await expect(mileage).toHaveValue("1,234");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/expenses") && r.request().method() === "POST");
  await expenseSave(page).click();
  expect(await (await saved).json()).toMatchObject({ amountKopecks: 126000, odometerKm: 1986, liters: 39.747 });
});

test("trip form edits miles without changing the canonical odometer unit", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("checkin.language", "en");
    localStorage.setItem("checkin.region.v1", JSON.stringify({ distance: "mi", region: "en-GB" }));
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785491000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/odometer", { data: { odometerKm: 1609 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /^On the road/ }).click();
  await page.getByRole("button", { name: /^New trip/ }).click();
  const sheet = page.getByRole("dialog", { name: "New trip" });
  await sheet.getByLabel(/^Budget,/).fill("100");
  const reading = sheet.getByLabel("Starting odometer, mi");
  await expect(reading).toHaveValue("999.8");
  await reading.fill("1100.5");
  await sheet.getByLabel("Route", { exact: true }).fill("Regional test");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/trips") && r.request().method() === "POST");
  await sheet.getByRole("button", { name: "Start trip", exact: true }).click();
  expect(await (await saved).json()).toMatchObject({ startOdometerKm: 1771 });
});

test("German grouping and decimal separators survive pasted mileage and pump entries", async ({ page, browserName, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("checkin.language", "en");
    localStorage.setItem("checkin.region.v1", JSON.stringify({ distance: "mi", volume: "us", region: "de-DE" }));
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785492000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await page.goto("/");
  const form = await openExpense(page);
  await openCompactMore(page);
  await form.getByLabel("Volume, US gal", { exact: true }).fill("12,345");
  await form.getByLabel(/^Price,/).fill("120");
  const mileage = form.getByLabel("Mileage, mi", { exact: true });
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText("1.234"));
    await mileage.focus();
    await mileage.press("ControlOrMeta+v");
  } else {
    await mileage.fill("1.234");
  }
  await expect(mileage).toHaveValue("1.234");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/expenses") && r.request().method() === "POST");
  await expenseSave(page).click();
  expect(await (await saved).json()).toMatchObject({ amountKopecks: 148140, odometerKm: 1986, liters: 46.731 });
});
