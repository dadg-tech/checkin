import type { Page } from "@playwright/test";
import { expect, getActiveCar, openProfile, test, withGarageServer } from "./garage.ts";

async function prepare(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Example", currency: "EUR" } })).toBeOK();
  return path;
}

async function openTransfer(page: Page) {
  await page.goto("/");
  const settings = await openProfile(page, "export");
  await expect(settings).toHaveAccessibleName("Transfer data");
  await expect(settings.getByRole("link", { name: /Download expense spreadsheet.*CSV/ })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Prepare journal" })).toBeVisible();
}

test("owner journal moves between independent servers with preflight and safe replay", async ({ page, browser, isMobile }, info) => {
  const path = await prepare(page, 804100000 + page.viewportSize()!.width);
  const entries = [
    { date: "2023-01-05", category: "fuel", amountKopecks: 950, liters: 11.123, odometerKm: 13021,
      tankStatus: "partial", missedPrevious: true, comment: 'text: "quoted",\n=example',
      exchange: { currency: "USD", amountMinor: 1000, rateMicros: 950000 } },
    { date: "2024-08-01", datePrecision: "month", category: "service", amountKopecks: 4600, comment: "Service",
      lineItems: [{ kind: "work", name: "Labor", quantity: 1, amountKopecks: 4600 }] },
    { date: "2022-01-05", category: "fuel", amountKopecks: 1250, comment: "Fuel stop", liters: 10.123, odometerKm: 5001 },
    { date: "2024-06-07", category: "parking", amountKopecks: 1250, comment: "North" },
    { date: "2024-06-07", category: "parking", amountKopecks: 1250, comment: "South", externalTransactionId: "parking-a" },
    { date: "2024-06-07", category: "parking", amountKopecks: 1250, comment: "South", externalTransactionId: "parking-b" },
  ] as const;
  for (const entry of entries) {
    await expect(await page.request.post(path + "/expenses", { data: { ...entry, ledgerCurrency: "EUR" } })).toBeOK();
  }
  await openTransfer(page);
  await page.getByRole("button", { name: "Prepare journal" }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download journal JSON" }).click();
  const exportPath = await (await downloading).path();

  const port = Number(process.env.CHECKIN_TRANSFER_E2E_PORT ?? 21290) + info.workerIndex;
  await withGarageServer(port, "garage", async ({ baseURL }) => {
    const destination = await browser.newPage({ baseURL, viewport: page.viewportSize(), isMobile, hasTouch: isMobile });
    try {
      const car = await prepare(destination, 804101000 + page.viewportSize()!.width);
      const records = async () => (await (await destination.request.get(car + "/expenses/export/all")).json()).items;
      await openTransfer(destination);
      const picker = destination.getByLabel(/Check a file for this car/);
      await picker.setInputFiles(exportPath);
      await expect(destination.getByText(/To add · 6/)).toBeVisible();
      await expect(await destination.request.post(car + "/expenses", {
        data: { ...entries[2], ledgerCurrency: "EUR", liters: 10.124, odometerKm: 5002 },
      })).toBeOK();
      const confirm = destination.getByRole("button", { name: "Import verified expenses" });
      await confirm.click();
      const refresh = destination.locator(".journal-transfer").getByRole("button", { name: "Check again", exact: true });
      await expect(refresh).toBeVisible();
      await expect(confirm).toHaveCount(0);
      await refresh.click();
      await expect(destination.getByText(/To add · 5/)).toBeVisible();
      const matches = destination.getByText("Review possible matches · 1", { exact: true });
      await expect(matches).toBeVisible();
      expect(await records()).toHaveLength(1);
      await confirm.click();
      await expect(destination.getByText("Entries added · 5")).toBeVisible();
      await expect(destination.getByText(/To add ·/)).toHaveCount(0);
      await expect(destination.getByRole("button", { name: "Import verified expenses" })).toHaveCount(0);
      await expect(destination.getByRole("button", { name: "Open transactions" })).toBeVisible();
      const saved = await records();
      expect(saved.map((row: { comment: string }) => row.comment)).toEqual([
        "Service", "North", "South", "South", entries[0].comment, entries[2].comment,
      ]);
      expect(saved[0]).toMatchObject(entries[1]);
      expect(saved[4]).toMatchObject(entries[0]);
      expect(saved[2].externalTransactionId).toBeNull();
      expect(saved[3].externalTransactionId).toBeNull();
      await destination.getByRole("button", { name: "Open transactions" }).click();
      await expect(destination.locator(".journal-transfer")).toHaveCount(0);
      await expect(destination.locator(".op-row[data-op]").filter({ hasText: "Service" })).toBeVisible();
      await openTransfer(destination);
      await picker.setInputFiles(exportPath);
      await expect(destination.getByText(/Duplicates skipped · 5/)).toBeVisible();
      await expect(confirm).toHaveCount(0);
      await matches.click();
      await expect(destination.getByText(/In file.*Fuel stop.*5,001\s+km.*10\.123\s+L/)).toBeVisible();
      await expect(destination.getByText(/in journal.*Fuel stop.*5,002\s+km.*10\.124\s+L/)).toBeVisible();
      await destination.getByRole("checkbox", { name: /Add · Row/ }).check();
      await expect(destination.getByText(/To add · 1/)).toBeVisible();
      await confirm.click();
      await expect(destination.getByText("Entries added · 1")).toBeVisible();
      expect(await records()).toHaveLength(7);
      await picker.setInputFiles(exportPath);
      await expect(destination.getByText(/Duplicates skipped · 6/)).toBeVisible();
      await expect(matches).toHaveCount(0);
      await expect(confirm).toHaveCount(0);
      expect(await records()).toHaveLength(7);
      expect(await destination.locator(".journal-transfer").evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    } finally {
      await destination.close();
    }
  });
});

test("five years of synthetic owner expenses import exactly once", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320", "One server-scale fixture per run");
  const { packJournal } = await import("../src/lib/journal-transfer.ts");
  const car = await prepare(page, 804105000);
  const expenses = Array.from({ length: 1827 }, (_, index) => ({
    id: 1 + index, createdBy: { id: 8, displayName: "Original owner" }, createdAt: "", updatedAt: "",
    date: new Date(Date.UTC(2020, 0, 1 + index)).toISOString().slice(0, 10),
    ledgerCurrency: "EUR", category: "fuel" as const, amountKopecks: 1010 + index, liters: 8.003,
    odometerKm: 5000 + index * 60, isFullTank: true, missedPrevious: false, comment: "Fill " + index,
    source: "manual" as const, attachmentCount: 0,
  }));
  const { file } = await packJournal(expenses, 8, "EUR");
  const upload = { name: file.name, mimeType: file.type, buffer: Buffer.from(await file.arrayBuffer()) };
  await openTransfer(page);
  const picker = page.getByLabel(/Check a file for this car/);
  await picker.setInputFiles(upload);
  await expect(page.getByText(/To add · 1827/)).toBeVisible();
  await page.getByRole("button", { name: "Import verified expenses" }).click();
  await expect(page.getByText("Entries added · 1827")).toBeVisible({ timeout: 15000 });
  await picker.setInputFiles(upload);
  await expect(page.getByText(/Duplicates skipped · 1827/)).toBeVisible();
  const saved = await (await page.request.get(car + "/expenses/export/all")).json();
  expect(saved.items).toHaveLength(expenses.length);
  for (const [index, source] of expenses.entries()) {
    const item = saved.items[expenses.length - 1 - index];
    expect([item.date, item.ledgerCurrency, item.amountKopecks, item.odometerKm, item.liters, item.comment])
      .toEqual([source.date, source.ledgerCurrency, source.amountKopecks, source.odometerKm, source.liters, source.comment]);
  }
});
