import { expect, getActiveCar, test } from "./garage.ts";

test("miles and US gallons persist on the device and save metric fuel records", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 785490000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await page.goto("/");
  await page.getByRole("button", { name: "Profile", exact: true }).first().click();
  await page.getByText("Region and units", { exact: true }).click();
  await page.getByLabel("Dates and numbers").selectOption("en-US");
  await page.getByRole("combobox", { name: "Distance" }).selectOption("mi");
  await page.getByLabel("Fuel volume").selectOption("us");
  await page.getByLabel("Fuel economy").selectOption("mpg-us");
  await page.getByRole("button", { name: "Save and reload" }).click();
  await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
  const form = page.getByRole("dialog", { name: "New expense" });
  await form.getByRole("button", { name: "Gallons, mileage and note" }).click();
  await form.getByLabel("US gallons").fill("10.5");
  await form.locator("#expense-fuel-price").fill("120");
  const mileage = form.getByLabel("Mileage, mi", { exact: true });
  await mileage.pressSequentially("1,23");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(mileage).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByText("Check the odometer reading in miles", { exact: true })).toBeVisible();
  await mileage.press("End");
  await mileage.pressSequentially("4");
  await expect(mileage).toHaveValue("1,234");
  const saved = page.waitForResponse(r => r.url().endsWith(path + "/expenses") && r.request().method() === "POST");
  await form.getByRole("button", { name: "Save", exact: true }).click();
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
  await page.getByRole("tab", { name: "Car" }).click();
  await page.getByRole("button", { name: /Trip mode/ }).press("Enter");
  const sheet = page.getByRole("dialog");
  const reading = sheet.getByLabel("Starting reading, mi");
  await expect(reading).toHaveValue("999.8");
  await reading.fill("1100.5");
  await sheet.getByLabel("Trip name").fill("Regional test");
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
  await page.getByRole("button", { name: "Add expense", exact: true }).first().click();
  const form = page.getByRole("dialog", { name: "New expense" });
  await form.getByRole("button", { name: "Gallons, mileage and note" }).click();
  await form.getByLabel("US gallons").fill("12,345");
  await form.locator("#expense-fuel-price").fill("120");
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
  await form.getByRole("button", { name: "Save", exact: true }).click();
  expect(await (await saved).json()).toMatchObject({ amountKopecks: 148140, odometerKm: 1986, liters: 46.731 });
});
