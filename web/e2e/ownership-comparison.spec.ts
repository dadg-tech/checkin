import { chooseCostMode, expect, getActiveCar, openAnalytics, test } from "./garage.ts";

test("compare keeping and replacing in EUR, including loan interest and miles", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-04-28T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("checkin.language", "en");
    localStorage.setItem("checkin.region.v1", JSON.stringify({ region: "en-US", distance: "mi" }));
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 805491000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Example", currency: "EUR" } })).toBeOK();
  await expect(await page.request.post(path + "/expenses", {
    data: { date: "2026-04-01", category: "fuel", ledgerCurrency: "EUR", amountKopecks: 5000, odometerKm: 10000 },
  })).toBeOK();
  await expect(await page.request.post(path + "/maintenance", { data: {
    kind: "service", title: "Scheduled inspection", dueDate: "2026-06-01", expectedAmountKopecks: 12500,
  } })).toBeOK();
  await page.goto("/");
  await openAnalytics(page);
  await chooseCostMode(page, "ownership");
  await page.getByText("Ownership cost simulator", { exact: true }).click();
  await page.getByText("Keep or replace your car", { exact: true }).click();
  const keep = page.getByRole("group", { name: "Keep", exact: true });
  const replace = page.getByRole("group", { name: "Replace", exact: true });
  const usePlan = page.getByLabel(/Use the next 12 months of scheduled service/);
  const running = keep.getByLabel("Annual running costs and tax");
  const original = await running.getAttribute("placeholder");
  await usePlan.check();
  await expect(running).not.toHaveAttribute("placeholder", original!);
  await usePlan.uncheck();
  await expect(running).toHaveAttribute("placeholder", original!);
  await keep.getByLabel("Sale value today").fill("10000");
  await keep.getByLabel("Resale at period end").fill("8000");
  await replace.getByLabel("Purchase price").fill("15000");
  await replace.getByLabel("Resale at period end").fill("12000");
  for (const side of [keep, replace]) {
    await side.getByLabel("Annual running costs and tax").fill("2000");
    await side.getByLabel("Annual insurance and documents").fill("500");
  }
  const table = page.getByRole("table", { name: "Ownership cost over the selected period" });
  await expect(table).toContainText("Cost per mi");
  await expect(table.getByRole("row", { name: /Total for period/ })).toContainText("4,500 EUR");
  await expect(page.getByText(/Savings from keeping/)).toContainText("1,000 EUR");
  await replace.getByLabel("Include loan interest").check();
  await expect(page.getByText(/Savings from keeping/)).toHaveCount(0);
  await replace.getByLabel("Amount borrowed").fill("10000");
  await replace.getByLabel("Annual rate").fill("12");
  await replace.getByLabel("Remaining months").fill("24");
  await expect(page.getByText(/Savings from keeping/)).toContainText("1,946.98 EUR");
  expect(await page.getByRole("main").evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await page.getByRole("button", { name: "2 years", exact: true }).click();
  await expect(usePlan).toHaveCount(0);
  await expect(table).toHaveCount(0);
  await expect(keep.getByLabel("Sale value today")).toHaveValue("10000");
  await expect(replace.getByLabel("Purchase price")).toHaveValue("15000");
  await expect(replace.getByLabel("Amount borrowed")).toHaveValue("10000");
  await expect(replace.getByLabel("Remaining months")).toHaveValue("24");
  await expect(page.getByText(/Enter the resale values for 24 months/)).toBeVisible();
  for (const side of [keep, replace]) {
    await expect(side.getByLabel("Resale at period end")).toHaveValue("");
    await expect(side.getByLabel("Annual running costs and tax")).toHaveValue("2000");
    await expect(side.getByLabel("Annual insurance and documents")).toHaveValue("500");
  }
  await keep.getByLabel("Resale at period end").fill("6500");
  await replace.getByLabel("Resale at period end").fill("9500");
  await expect(table.getByRole("row", { name: /Total for period/ })).toContainText("8,500 EUR");
  await page.getByRole("button", { name: "1 year", exact: true }).click();
  await expect(keep.getByLabel("Resale at period end")).toHaveValue("8000");
  await expect(replace.getByLabel("Resale at period end")).toHaveValue("12000");
  await expect(page.getByText(/Savings from keeping/)).toContainText("1,946.98 EUR");
  await page.getByRole("button", { name: "2 years", exact: true }).click();
  await expect(keep.getByLabel("Resale at period end")).toHaveValue("6500");
  await expect(replace.getByLabel("Resale at period end")).toHaveValue("9500");
  const reset = page.getByRole("button", { name: "Reset comparison" });
  await reset.click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(keep.getByLabel("Resale at period end")).toHaveValue("6500");
  await expect(replace.getByLabel("Resale at period end")).toHaveValue("9500");
  await reset.click();
  await confirmation.getByRole("button", { name: "Reset comparison" }).click();
  await page.getByRole("button", { name: "1 year", exact: true }).click();
  await expect(keep.getByLabel("Resale at period end")).toHaveValue("");
  await expect(replace.getByLabel("Include loan interest")).not.toBeChecked();
  await expect(keep.getByLabel("Sale value today")).toHaveValue("");
});
