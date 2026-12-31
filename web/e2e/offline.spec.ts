import { expect, openExpense, test } from "./garage.ts";

test.use({ serviceWorkers: "allow" });

test("офлайн открывается минимальный гараж из оболочки, данные и история не кэшируются", { tag: "@smoke" }, async ({ browserName, page, context }) => {
  test.skip(browserName !== "chromium", "Проверяем установленный service worker в Chromium");
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 784455001 } })).toBeOK();
  await page.goto("/");
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await page.waitForFunction(() => {
    const raw = localStorage.getItem("checkin:offline-envelope:v1");
    if (!raw) return false;
    try {
      const envelope = JSON.parse(raw);
      return envelope.car && envelope.cars?.length > 0;
    } catch {
      return false;
    }
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const paths = ["/api/v1/cars", "/api/v1/auth/session"];
  const fetchStatuses = () => page.evaluate(urls => Promise.all(
    urls.map(url => fetch(url).then(r => r.status, () => 0)),
  ), paths);
  expect(await fetchStatuses()).toEqual([200, 200]);
  const cached = await page.evaluate(async () => {
    const keys = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()));
    return keys.flat().map(request => new URL(request.url).pathname);
  });
  expect(cached).toContain("/index.html");
  expect(cached.filter(path => path.startsWith("/api/"))).toEqual([]);
  expect(cached.filter(path => /^\/assets\/(AdminPanel|bmw-guide|pdf|BmwXray|BankImportSheet|checkin-|ServiceMap|tesseract)/.test(path))).toEqual([]);
  expect(cached.some(path => /^\/assets\/App-.*\.js$/.test(path))).toBe(true);
  expect(cached.some(path => /^\/assets\/CarSheet-.*\.js$/.test(path))).toBe(true);
  expect(cached.some(path => /^\/assets\/SymptomsSheet-.*\.js$/.test(path))).toBe(true);
  expect(cached.some(path => /^\/assets\/Service-.*\.js$/.test(path))).toBe(true);
  expect(cached.some(path => /^\/assets\/Journal-.*\.js$/.test(path))).toBe(true);
  expect(cached.filter(path => /^\/assets\/(WorkspaceToolsPanel|OverviewTab|ExpensesTab|MaintenanceTab|JournalTab)-/.test(path))).toEqual([]);
  await context.setOffline(true);
  expect(await fetchStatuses()).toEqual([0, 0]);
  const shell = await page.goto("/");
  expect(shell?.ok()).toBe(true);
  expect(await shell?.headerValue("content-type")).toContain("text/html");
  await expect(page.getByRole("button", { name: /^Пробег/ })).toBeVisible();
  const summary = page.locator(".offline-banner summary");
  await expect(summary).toHaveText("Нет интернета");
  await summary.click();
  await expect(page.getByText(/Заправку, расход, пробег и симптом можно сохранить на устройстве/)).toBeVisible();
  await summary.click();
  const form = await openExpense(page);
  await expect(form.getByRole("button", { name: "Топливо", exact: true })).toBeEnabled();
  await expect(form.getByRole("button", { name: "Мойка", exact: true })).toBeEnabled();
  await expect(page.goto("/api/v1/auth/telegram/login")).rejects.toThrow(/net::ERR_/);
});
