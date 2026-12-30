import { expect, getActiveCar, test } from "./garage.ts";

test("compact glass stays on controls and the active hero uses one source", async ({ page, browserName }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage only");
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 749983000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  const end = new Date();
  end.setUTCDate(end.getUTCDate() + 5);
  await expect(await page.request.post(path + "/maintenance", { data: {
    kind: "service", title: "Замена свечей зажигания", intervalMonths: 6, dueDate: end.toISOString().slice(0, 10),
  } })).toBeOK();
  await page.goto("/");
  const dock = page.locator(".tabbar .glass-dock");
  await expect(dock).toBeVisible();
  const drawer = page.locator(".event-drawer .events-trigger");
  const header = page.locator(".auto-head");
  await expect(drawer).toHaveCSS("backdrop-filter", /blur\(/);
  await expect(drawer).toHaveCSS("border-bottom-left-radius", "28px");
  await expect(drawer.locator(".events-trigger-label")).toHaveText("Замена свечей зажигания");
  await expect(drawer.locator(".events-detail")).toBeVisible();
  const notification = (await drawer.boundingBox())!;
  expect((await header.boundingBox())!.y - notification.y - notification.height).toBeCloseTo(8, 0);
  await expect(page.locator(".auto-head.glass-surface, .auto-row.glass-surface")).toHaveCount(0);
  const hero = page.locator(".auto-photo img");
  await expect(hero).toHaveAttribute("fetchpriority", "high");
  await hero.evaluate(async img => { await (img as HTMLImageElement).decode(); });
  const requests = await page.evaluate(() => performance.getEntriesByType("resource")
    .filter(entry => /bmw-g30-studio.*\.(avif|webp)$/.test(entry.name)).map(entry => entry.name));
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatch(/\.avif$/);
  await expect(dock).toHaveCSS("backdrop-filter", /blur\(/);
  const optics = await dock.evaluate(node => getComputedStyle(node).backdropFilter);
  expect(optics.includes("url(")).toBe(browserName === "chromium");
  if (browserName === "chromium") {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    for (const node of [dock, drawer, page.locator(".tabbar .tab-plus")]) {
      await expect(node).toHaveCSS("backdrop-filter", "none");
      await expect(node).toHaveCSS("background-color", /^rgb\(/);
    }
  }
  await page.locator("#tab-maintenance").click();
  await expect(page.locator("#mobile-view .m-head")).toHaveCount(0);
  const sections = (await page.locator(".dock-row .service-tabs").boundingBox())!;
  const plus = (await page.locator(".tab-plus").boundingBox())!;
  const main = (await page.locator(".tabbar .tabs").boundingBox())!;
  expect(sections.y).toBeCloseTo(plus.y, 0);
  expect(sections.x + sections.width).toBeLessThanOrEqual(plus.x);
  expect(sections.y + sections.height).toBeLessThanOrEqual(main.y);
  await expect(page.locator(".service-tabs .glass-pill")).toHaveCSS("backdrop-filter", "none");
  await page.locator(".service-tabs button").nth(1).click();
  await expect(page.locator(".service-tabs [aria-selected=true] .glass-pill")).toHaveCount(1);
});
