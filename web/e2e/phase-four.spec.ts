import { expect, openExpense, test } from "./garage.ts";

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
  const details = dialog.getByRole("button", { name: /Комментарий и чек/ });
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
