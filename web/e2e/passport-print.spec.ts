import type { ServiceBookResponse } from "../../shared/types.ts";
import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";

for (const lang of ["ru", "en"] as const) {
  test(`vehicle passport isolates resale and private print documents (${lang})`, async ({ page, browserName }, testInfo) => {
    const en = lang === "en";
    await page.route("https://telegram.org/**", route => route.abort());
    await page.addInitScript(value => localStorage.setItem("checkin.language", value), lang);
    await expect(await page.request.post("/api/v1/auth/dev-login", {
      data: { telegramId: (en ? 784560000 : 784561000) + page.viewportSize()!.width },
    })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
    await expect(await page.request.patch(path, {
      data: { name: "PrivateOwner", plate: "A100BC", spec: "PrivateSpec" },
    })).toBeOK();
    await expect(await page.request.put(path + "/passport", {
      data: { vin: "WVGZZZ5NZKW123456", items: [{ key: "Phone", value: "PrivatePhone" }] },
    })).toBeOK();
    await expect(await page.request.post(path + "/service-logs", {
      data: {
        kind: "repair", title: "PrivateWork", doneDate: "2025-06-15",
        amountKopecks: 987654, comment: "PrivateNote", odometerKm: 56789,
      },
    })).toBeOK();
    // Exercise print pagination with multiple years of synthetic service records.
    if (en) await page.route("**" + path + "/service-book", async route => {
      const response = await route.fetch();
      const book: ServiceBookResponse = await response.json();
      const work = book.works[0]!;
      book.works = Array.from({ length: 72 }, (_, i) => ({
        ...work,
        id: 90000 + i,
        evidence: i === 0 ? "qr" : i === 1 ? "receipt" : i === 2 ? "attachment" : "none",
        doneDate: new Date(Date.UTC(2025, 5 - i, 15)).toISOString().slice(0, 10),
        odometerKm: 56789 - 500 * i,
      }));
      await route.fulfill({ response, json: book });
    });
    await page.goto("/");
    await openServiceSection(page, en ? "History" : "История");
    await page.getByRole("button", { name: en ? /^Service book/ : /^Сервисная книжка/ }).click();
    const buyer = page.getByRole("button", { name: en ? "Buyer vehicle passport" : "Паспорт для покупателя" });
    const optIn = page.getByRole("checkbox", { name: en ? "Private copy" : "Личная копия" });
    const owner = page.getByRole("button", { name: en ? "Open private copy" : "Открыть личную копию" });
    await expect(optIn).not.toBeChecked();
    await expect(owner).toHaveCount(0);
    const warning = page.getByText(en ? "Private owner copy" : "Личная копия владельца", { exact: true });
    await expect(warning).toBeHidden();
    await page.emulateMedia({ media: "print" });
    await expect(warning).toBeVisible();
    await expect(page.locator(".service-book-private-print")).toContainText("VIN");
    await page.emulateMedia({ media: "screen" });
    for (const mode of ["buyer", "owner", "buyer-again"] as const) {
      if (mode !== "buyer") {
        await optIn.check();
        await expect(buyer).toHaveCount(0);
        await expect(page.getByRole("heading", { name: en ? "Private vehicle passport" : "Личный паспорт автомобиля" })).toBeVisible();
        await expect(page.locator(".service-book-toolbar")).toContainText(/VIN.*(Ссылка не создаётся|No link is created)/);
        if (mode === "buyer-again") await optIn.uncheck();
      }
      const popup = page.waitForEvent("popup");
      await (mode === "owner" ? owner : buyer).click();
      const preview = await popup;
      await expect(preview.getByRole("heading", { name: en ? "Vehicle passport" : "Паспорт автомобиля" })).toBeVisible();
      expect(await preview.evaluate(() => window.opener === null)).toBe(true);
      await expect(preview.locator("img, a, iframe, video, canvas, script")).toHaveCount(0);
      const printable = preview.getByRole("main");
      await expect(printable.getByRole("heading", { name: en ? "Work by year" : "Работы по годам" })).toHaveCount(mode === "owner" ? 0 : 1);
      await expect(printable).toContainText(/56\s?[,\s]?789/);
      await expect(printable).not.toContainText(/PrivatePhone|PrivateNote/);
      await expect(printable.locator("table").last().locator("tbody tr")).toHaveCount(en ? 72 : 1);
      for (const label of en ? ["QR scan", "Receipt", "Attachment"] : ["Нет отметки"]) {
        await expect(printable.getByRole("cell", { name: label, exact: true })).toBeVisible();
      }
      if (mode === "owner") {
        await expect(printable).toContainText("PrivateOwner");
        await expect(printable).toContainText("WVGZZZ5NZKW123456");
        await expect(printable).toContainText("PrivateWork");
      } else {
        await expect(printable).toContainText(en ? "Buyer copy" : "Для покупателя");
        await expect(printable).toContainText(en ? "Repair" : "Ремонт");
        expect(await preview.content()).not.toMatch(/Private|WVGZZZ|123456|A100BC|9[,\s]?876|₽/);
      }
      if (browserName === "chromium" && mode !== "buyer-again") {
        const pdfPath = testInfo.outputPath(`${mode}-${lang}.pdf`);
        const pdf = await preview.pdf({ path: pdfPath, format: "A4", displayHeaderFooter: false, tagged: true });
        expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
        await testInfo.attach(`${mode}-${lang}.pdf`, { path: pdfPath, contentType: "application/pdf" });
      }
      await preview.close();
      await expect(optIn).not.toBeChecked();
    }
  });
}

test("hosted buyer PDF survives plan expiry while the annual work summary follows Pro", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 784562000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await expect(await page.request.post(path + "/service-logs", {
    data: { kind: "repair", title: "PrivateWork", doneDate: "2025-06-15", odometerKm: 56789 },
  })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), billingEnabled: true } });
  });
  await page.clock.install();
  for (const active of [true, false]) {
    const now = await page.evaluate(() => Date.now());
    let reads = 0;
    await page.route("**/api/v1/billing", route => {
      const first = ++reads === 1;
      const premiumUntil = first || active ? new Date(now + (first ? 300_000 : 600_000)).toISOString() : undefined;
      return route.fulfill({ json: { linked: true, premiumUntil } });
    }, { times: 2 });
    await page.goto("/");
    await openServiceSection(page, "История");
    const plan = page.waitForResponse("**/api/v1/billing");
    await page.getByRole("button", { name: /^Сервисная книжка/ }).click();
    await (await plan).finished();
    await expect(page.getByRole("button", { name: "Паспорт для покупателя" })).toBeVisible();
    const renewal = page.waitForResponse("**/api/v1/billing");
    await page.clock.fastForward(293_000);
    await (await renewal).finished();
    await page.clock.fastForward(10_000);
    const popup = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Паспорт для покупателя" }).click();
    const preview = await popup;
    await expect(preview.getByRole("heading", { name: "Обслуживание и ремонт" })).toBeVisible();
    await expect(preview.getByRole("heading", { name: "Работы по годам" })).toHaveCount(active ? 1 : 0);
    await expect(preview.getByRole("main")).not.toContainText("PrivateWork");
    await preview.close();
  }
});
