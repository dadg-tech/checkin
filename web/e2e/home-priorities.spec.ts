import AxeBuilder from "@axe-core/playwright";
import { expect, getActiveCar, test } from "./garage.ts";

import type { Page } from "@playwright/test";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

// Chromium buffers layout shifts, so they can be read after the page settles.
async function layoutShift(page: Page) {
  return page.evaluate(() => new Promise<{ supported: boolean; total: number }>(resolve => {
    if (!PerformanceObserver.supportedEntryTypes.includes("layout-shift")) return resolve({ supported: false, total: 0 });
    let total = 0;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) total += (entry as PerformanceEntry & { value: number }).value;
    }).observe({ type: "layout-shift", buffered: true });
    setTimeout(() => resolve({ supported: true, total }), 200);
  }));
}

for (const [index, theme] of (["light", "dark"] as const).entries()) {
  test(`busy garage puts urgent work first and stays stable in ${theme}`, async ({ page, isMobile }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://telegram.org/**", route => route.abort());
    await page.addInitScript(pref => {
      localStorage.setItem("checkin_theme_pref", pref);
    }, theme);
    const telegramId = 719400000 + index * 10000 + page.viewportSize()!.width;
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.put(path + "/onboarding", { data: { name: "City car", odometerKm: 124000 } })).toBeOK();
    for (const [url, data] of [
      ["/expenses", { date: day(0), category: "fuel", amountKopecks: 345000, odometerKm: 124100, liters: 52 }],
      ["/maintenance", { title: "Замена масла", kind: "service", dueDate: day(-20) }],
      ["/maintenance", { title: "Полис ОСАГО", kind: "document", dueDate: day(6) }],
      ["/maintenance", { title: "Диагностическая карта", kind: "document", dueDate: day(-3) }],
      ["/issues", { title: "Стук в подвеске", severity: "high" }],
      ["/parking", { durationMinutes: 30, spotNote: "Ряд Б" }],
    ] as const) await expect(await page.request.post(path + url, { data })).toBeOK();

    await page.goto("/");
    const home = page.locator(".home-dashboard");
    const urgent = home.locator(".auto-head .auto-next");
    await expect(urgent).toHaveCount(1);
    await expect(urgent).toContainText("Стук в подвеске");
    const tasks = home.getByRole("region", { name: "Ближайшие дела" });
    await expect(tasks.getByRole("button")).toHaveText([/Замена масла.*ТО просрочено/]);
    const documents = home.locator(".mobile-documents");
    await expect(documents.locator('[data-kind="osago"]')).toHaveAttribute("data-status", "soon");
    await expect(documents.locator('[data-kind="plan"]')).toContainText("Диагностическая карта");
    if (!isMobile) await expect(home).toContainText("Явных пропусков нет");
    await page.waitForLoadState("networkidle");
    const shift = await layoutShift(page);
    info.annotations.push({ type: "cls", description: `${shift.supported} ${shift.total}` });
    expect(shift.total).toBeLessThan(0.1);
    const { violations } = await new AxeBuilder({ page }).include(".home-dashboard").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(violations.map(item => [item.id, item.nodes.map(node => node.target)])).toEqual([]);
    if (process.env.HOME_SHOTS) await page.screenshot({ path: `${process.env.HOME_SHOTS}/${info.project.name}-${theme}.png` });

    await expect(home.locator(".road-time")).toHaveText(/^Осталось \d+:\d\d$/);
    const finish = home.getByRole("button", { name: "Завершить", exact: true });
    expect((await finish.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await finish.click();
    await home.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(home.locator(".road-time")).toBeVisible();
    await finish.click();
    if (process.env.HOME_SHOTS) await page.screenshot({ path: `${process.env.HOME_SHOTS}/${info.project.name}-${theme}-confirm.png` });
    await home.getByRole("button", { name: "Завершить без расхода", exact: true }).click();
    await expect(home.locator(".road-parking")).toHaveCount(0);
  });
}

test("first visit stays stable and does not guess the car model", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 719450000 + page.viewportSize()!.width } })).toBeOK();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Первая запись" })).toBeVisible();
  await expect(page.locator(".auto-fact")).toHaveText("Укажите модель");
  await expect(page.locator(".home-dashboard")).not.toContainText("BMW");
  for (const name of ["Камера", "Голос", "Файл"]) {
    const lines = await page.getByRole("button", { name, exact: true }).evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button.lastChild!);
      return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
    });
    expect(lines, `${name} stays on one line`).toBe(1);
  }
  await page.waitForLoadState("networkidle");
  if (process.env.HOME_SHOTS) await page.screenshot({ path: `${process.env.HOME_SHOTS}/${info.project.name}-first.png` });
  const shift = await layoutShift(page);
  info.annotations.push({ type: "cls", description: `${shift.supported} ${shift.total}` });
  expect(shift.total).toBeLessThan(0.1);
});
