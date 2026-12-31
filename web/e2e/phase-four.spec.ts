import { expect, openExpense, test } from "./garage.ts";

test("the garage loads the expense form on demand and keeps focus inside it", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const assets: string[] = [];
  page.on("request", request => {
    const asset = new URL(request.url()).pathname.match(/\/assets\/(ExpenseSheet|WideSidebar)-[\w-]+\.css$/);
    if (asset) assets.push(asset[1]!);
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 749105000 + page.viewportSize()!.width },
  })).toBeOK();
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Расходы" })).toBeVisible();
  const compact = await page.locator('.app-viewport[data-layout="compact"]').count();
  expect(assets).toEqual(compact ? [] : ["WideSidebar"]);
  const dialog = await openExpense(page);
  const amount = dialog.locator("#rec-amount");
  await expect(amount).toBeFocused();
  await expect(dialog.locator("#rec-day")).toBeVisible();
  await expect(amount).toBeFocused();
  expect(assets.filter(name => name === "ExpenseSheet")).toHaveLength(1);
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Новый расход", exact: true })).toBeFocused();
});

test("Telegram SDK scans one receipt and leaves the expense unsaved", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    const events: string[] = [];
    Object.assign(window, {
      nativeEvents: events,
      Telegram: {
        WebView: {},
        WebApp: { platform: "ios", version: "8.0", initData: "", ready() {}, expand() {}, isVersionAtLeast: () => true },
      },
      TelegramWebviewProxy: { postEvent(event: string) { events.push(event); } },
    });
  });
  const events = () => page.evaluate(() => (window as unknown as { nativeEvents: string[] }).nativeEvents);
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 748292000 + page.viewportSize()!.width },
  })).toBeOK();
  const launch = new URLSearchParams({ tgWebAppPlatform: "ios", tgWebAppVersion: "8.0", tgWebAppThemeParams: "{}" });
  await page.goto("/#" + launch);
  await expect.poll(events).toContain("web_app_request_safe_area");
  const dialog = await openExpense(page);
  const details = dialog.getByRole("button", { name: /Добавить чек или комментарий/ });
  if (await details.getAttribute("aria-expanded") !== "true") await details.click();
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/expenses")) writes.push(request.url());
  });
  await dialog.getByRole("button", { name: "Сканировать QR чека" }).click();
  await expect.poll(events).toContain("web_app_open_scan_qr_popup");
  const qr = "t=20261115T2345&s=1233.45&fn=1234567890123456&i=42&fp=1234567890&n=1";
  const parsed = page.waitForResponse(response => response.url().endsWith("/receipts/parse-qr"));
  await page.evaluate(data => {
    const bridge = (window as unknown as { Telegram: { WebView: { receiveEvent: (name: string, detail: { data: string }) => void } } }).Telegram.WebView;
    bridge.receiveEvent("qr_text_received", { data: " " });
    bridge.receiveEvent("qr_text_received", { data });
  }, qr);
  expect((await parsed).request().postDataJSON().text).toBe(qr);
  await expect.poll(events).toContain("web_app_close_scan_qr_popup");
  await expect(dialog).toBeVisible();
  expect(writes).toEqual([]);
});
