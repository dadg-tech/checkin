import { expect, test } from "./garage.ts";

const description = "Записывайте расходы и пробег машины в Telegram. Чек-ин посчитает траты и напомнит о ТО.";

test.describe("публичная главная без JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("в HTML есть описание сервиса и метаданные", { tag: "@smoke" }, async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Личный гараж" })).toBeVisible();
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", description);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", "Чек-ин — личный гараж");
    await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", description);
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary");
    await expect(page.locator('link[rel="icon"][href="/favicon.ico"]')).toHaveCount(1);
  });
});

test("robots.txt задаёт правила обхода и указывает sitemap рабочего сайта", async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  const text = await response.text();
  expect(text).toContain("Sitemap: https://garage.example/sitemap.xml");
  for (const rule of [
    "Disallow: /api/",
    "Disallow: /assets/bmw-covers/",
    "Disallow: /checkin-fuel.shortcut",
    "Disallow: /checkin-watch.shortcut",
    "Disallow: /checkin-odometer.yaml",
  ]) {
    expect(text).toContain(rule);
  }
  for (const path of ["/v/", "/admin"]) {
    expect(text).not.toContain(`Disallow: ${path}`);
  }
});

test("sitemap перечисляет главную страницу", async ({ request }) => {
  const origin = "https://garage.example";
  const paths = ["/"];
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  const urls = Array.from((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g), ([, url]) => url);
  expect(urls.toSorted()).toEqual(paths.map((path) => origin + path).toSorted());

  await Promise.all(paths.map(async (path) => {
    const page = await request.get(path);
    expect(page.status()).toBe(200);
    expect(page.headers()["content-type"]).toContain("text/html");
    expect(page.headers()["x-robots-tag"] ?? "").not.toContain("noindex");
    const html = await page.text();
    expect(html).toMatch(/<meta name="description" content="[^"]{20,}"\s*\/?>/);
    expect(html).not.toContain("noindex");
  }));
});

test("сервер выставляет noindex только для внутренних страниц", async ({ request }) => {
  const internalPaths = ["/admin", "/admin/analytics", "/journal"];
  const publicPaths = ["/", "/favicon.svg", "/robots.txt", "/checkin-fuel.shortcut", "/checkin-watch.shortcut"];
  await Promise.all([
    ...internalPaths.map(async (path) => {
      const response = await request.get(path);
      expect(response.status()).toBe(200);
      expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
    }),
    ...publicPaths.map(async (path) => {
      const response = await request.get(path);
      expect(response.ok()).toBe(true);
      expect(response.headers()["x-robots-tag"]).toBeUndefined();
    }),
  ]);
});

test("открытая главная сохраняет индексацию, закрытый путь и передача истории получают noindex", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Локальный вход (dev)" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Личный гараж" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow, noarchive");

  await page.goto("/#transfer=preview");
  await expect(page.getByRole("heading", { name: "Ссылка недоступна" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow, noarchive");
});

test("вошедший пользователь на корне не индексируется", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 128000001, displayName: "Индексация" },
  })).toBeOK();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Профиль и настройки", exact: true })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow, noarchive");
});
