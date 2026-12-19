import { expect, test } from "./garage.ts";

test.use({ serviceWorkers: "allow" });

test("the installed PWA fetches the admin document with its own policy", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const home = await page.goto("/");
  expect(home?.headers()["content-security-policy"]).toContain("https://web.telegram.org");
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated");

  const admin = await page.goto("/admin/analytics");
  expect(admin?.fromServiceWorker()).toBe(false);
  expect(admin?.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(admin?.headers()["referrer-policy"]).toBe("strict-origin");
});

test("the garage shell loads inside Telegram Web", async ({ page, baseURL }) => {
  await page.route("https://garage.example/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const response = await route.fetch({ url: new URL(path, baseURL).href });
    await route.fulfill({ response });
  });
  await page.route("https://web.telegram.org/checkin-preview", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><iframe src="https://garage.example/" title="Чек-ин"></iframe>',
  }));
  await page.route("https://telegram.org/**", (route) => route.fulfill({
    contentType: "text/javascript",
    body: "window.checkinTelegramSDKLoaded = true;",
  }));
  await page.goto("https://web.telegram.org/checkin-preview");
  const garage = page.frameLocator("iframe[title='Чек-ин']");
  await expect(garage.locator("#root")).toBeVisible();
  await expect.poll(() => garage.locator("html").evaluate(() => Reflect.get(window, "checkinTelegramSDKLoaded"))).toBe(true);
});
