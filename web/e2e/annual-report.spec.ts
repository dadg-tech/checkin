import { readFile } from "node:fs/promises";
import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, openAnalytics, test } from "./garage.ts";

test("yearly shares are aggregate-only and the consumption comparison respects partial and missed fills", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2025-01-30T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: async (payload: ShareData) => { document.documentElement.dataset.annual = JSON.stringify(payload); },
    });
  });
  const path = await loginWithCar(page.request, 812600 + page.viewportSize()!.width);
  await expect(await page.request.patch(path, { data: { name: "Private vehicle", plate: "А123БВ77" } })).toBeOK();
  const fills = [
    { liters: 40, odometerKm: 50000 },
    { liters: 40, odometerKm: 50500 },
    { liters: 40, odometerKm: 51000 },
    { liters: 40, odometerKm: 51500 },
    { liters: 10, isFullTank: false },
    { liters: 40, odometerKm: 52000 },
    { liters: 65, odometerKm: 52500, missedPrevious: true },
    { liters: 60, odometerKm: 53000 },
  ];
  for (const [i, fill] of fills.entries()) {
    const data = { category: "fuel", amountKopecks: 100000, date: "2025-01-0" + (i + 1), comment: "Private note", ...fill };
    await expect(await page.request.post(path + "/expenses", { data })).toBeOK();
  }
  await page.goto("/?campaign=personal#secret");
  await openAnalytics(page);
  await page.locator(".money-fuel-stats").click();
  const alert = page.locator("details").filter({ hasText: "Отклонения расхода топлива" });
  await alert.locator("summary").click();
  await expect(alert.getByRole("listitem")).toHaveCount(1);
  await expect(alert.getByRole("listitem")).toContainText("+25%");
  await page.keyboard.press("Escape");

  const annualOpener = page.locator('[data-report="annual"]');
  const showReport = page.locator("[data-show-report]");
  await expect(annualOpener.or(showReport).first()).toBeVisible();
  if (!await annualOpener.isVisible() && await showReport.isVisible()) {
    await showReport.click();
  }
  await annualOpener.click();
  const report = page.locator(".annual-report");
  await report.locator("summary").click();
  const preview = await report.locator(".annual-report-preview").innerText();
  expect(preview).toMatch(/Заправки · 8/);
  expect(preview).not.toMatch(/Private|А123БВ77|₽|personal|secret|https?:/);
  await report.getByRole("button", { name: "Поделиться" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-annual", JSON.stringify({ text: preview }));
  await report.getByRole("checkbox").check();
  const download = page.waitForEvent("download");
  await report.getByRole("button", { name: "Скачать TXT" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("checkin-2025.txt");
  const text = await readFile(await file.path(), "utf8");
  expect(text).toMatch(/8\s000\s₽/);
  expect(text).not.toMatch(/Private|А123БВ77|personal|secret|https?:/);
  await report.locator("summary").click();
  await report.locator("summary").click();
  await expect(report.getByRole("checkbox")).not.toBeChecked();
});
